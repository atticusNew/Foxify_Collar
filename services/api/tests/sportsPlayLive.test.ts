/**
 * The play record, live: the gaps and stale prices found as the readings arrive, what each
 * message carries, what is written into the game's record of them, how the replay grades what
 * was sent against what followed, and the stream they are handed on by.
 *
 * No test here reaches a venue. The stream is asked over a real socket on this machine.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { renderPlayHtml, type PlayView } from "../src/sportsVenues/playHtml";
import { KEEPER_KEY_MIN, PlayKeeper, liveSendsFrom, playKeeperConfig, playKeeperRoute } from "../src/sportsVenues/playKeeper";
import { LIVE_FAIR_STEP, PLAY_MIN_USD, PLAY_TRADABLE, PlayLive, playThrough, type LiveEvent, type LiveGap, type LiveLine, type LiveSignal } from "../src/sportsVenues/playLive";
import { parsePlay, playFeeAt, playFileKey, type PlayHead } from "../src/sportsVenues/playRecord";
import { PlayRecorder } from "../src/sportsVenues/playRecorder";
import { PLAY_RULES, analysePlay, playView, summarisePlay } from "../src/sportsVenues/playReplay";
import type { PlaySink, PlaySource } from "../src/sportsVenues/playSources";
import { PlayStream, STREAM_MAX_LISTENERS, narrowFrom } from "../src/sportsVenues/playStream";
import { VENUES, type Game, type Side, type SideQuote, type Venue, type VenueListing } from "../src/sportsVenues/types";

const T0 = Date.parse("2026-12-12T01:00:00Z");
const KEY = "nba:DEN:GSW:2026-12-11";
const TICKERS = "KXNBAGAME-26DEC11DENGSW-DEN|KXNBAGAME-26DEC11DENGSW-GSW";
const RECORDER_KEY = "a-recorder-key-0123456789";
const SIGNALS_KEY = "a-signals-key-0123456789x";
const S = 1000;
const tmp = (name: string): string => mkdtempSync(join(tmpdir(), `sv-live-${name}-`));
const none: SideQuote = { bidCents: 0, askCents: 0, bidQty: 0, askQty: 0 };
const FEES: Partial<Record<Venue, number>> = { kalshi: 0.07, novig: 0.06, prophetx: 0, polymarket_us: 0.095 };
// Novig has one fee before the start and another in play, and its listing before the start says both. Here they
// are none and 6% of p(1-p), to keep the sums short (its own are 3% and 6%)
const listing = (venue: Venue): VenueListing => ({ venue, id: venue === "kalshi" ? TICKERS : `${venue}-1`, away: none, home: none, feeTheta: venue === "novig" ? 0 : (FEES[venue] ?? 0), ...(venue === "novig" ? { feeThetaLive: FEES.novig } : {}), awayName: "Nuggets", homeName: "Warriors" });
const GAME: Game = { key: KEY, league: "nba", awayCode: "DEN", homeCode: "GSW", awayName: "Denver Nuggets", homeName: "Golden State Warriors", startsAt: new Date(T0).toISOString(), startSource: "venue", listings: (["kalshi", "novig", "prophetx", "polymarket_us"] as Venue[]).map(listing) };
// the engine as it was first written: every venue one to send for, and no least worth. What it sends for by
// itself (the venues an order can be placed on, from $10) is in its own tests below
const EVERY = { tradable: [...VENUES], minUsd: 0 };
const HEAD: PlayHead = { key: KEY, league: "nba", awayCode: "DEN", homeCode: "GSW", awayName: "Denver Nuggets", homeName: "Golden State Warriors", startMs: T0, venues: { kalshi: { id: TICKERS, fee: { theta: 0.07 } }, novig: { id: "novig-1", fee: { theta: 0.06 }, feePre: { theta: 0 } }, prophetx: { id: "prophetx-1", fee: { theta: 0 } }, polymarket_us: { id: "polymarket_us-1", fee: { theta: 0.095 } } } };

function handSource(): PlaySource & { sink: PlaySink | null } {
  const self = { what: "novig" as const, sink: null as PlaySink | null, watch() {}, start(sink: PlaySink) { self.sink = sink; }, stop() {}, health: () => ({ feed: "by hand" }) };
  return self;
}

/**
 * One game as a recorder with the live engine on reads it: Kalshi heard on a stream (a line a
 * second), Novig asked at every half second and ProphetX at every .6, Polymarket US every 30
 * seconds. Two minutes before the start to 200 seconds after. The books:
 *
 *   before the start   all at 49/51. At -60.0 Kalshi and at -59.4 ProphetX go to 53/55; Novig
 *                      follows at -57.5. So Novig's offer of 51 is stale for 2.5 seconds, and
 *                      costs 51: this Novig charges no fee before the start.
 *   in play            at 60.0 Kalshi and at 60.6 ProphetX go to 59/61; Novig follows at 62.5.
 *   Polymarket US      follows two and a half minutes into the game.
 *   the score          on the scoreboard as under way at +30 s, and as over, Denver ahead, at +200 s.
 */
function recorded(dir: string, listeners: (rec: PlayRecorder) => void = () => {}): { text: string; events: LiveEvent[]; rec: PlayRecorder } {
  let now = T0 - 120 * S;
  const src = handSource();
  const rec = new PlayRecorder({ dir, now: () => now, log: () => {}, sources: [src], live: EVERY });
  const events: LiveEvent[] = [];
  listeners(rec);
  rec.live!.listen((e) => void events.push(e));
  rec.watch([GAME], now);
  rec.start();
  const sink = src.sink as PlaySink;
  const book: Partial<Record<Venue, number>> = { kalshi: 49, novig: 49, prophetx: 49, polymarket_us: 49 };
  const say = (venue: Venue, ms: number): void => {
    const bid = book[venue] as number;
    sink.quote(venue, KEY, "away", ms, 0, { bidCents: bid, bidQty: 500, askCents: bid + 2, askQty: 500 });
    sink.quote(venue, KEY, "home", ms, 0, { bidCents: 98 - bid, bidQty: 500, askCents: 100 - bid, askQty: 500 });
  };
  const steps: Array<{ ms: number; run: () => void }> = [];
  const poll = (venue: Venue, ms: number): void => void steps.push({ ms, run: () => (say(venue, ms), sink.read(venue, KEY, ms, 40, "p")) });
  const move = (venue: Venue, sec: number, bid: number): void => void steps.push({ ms: T0 + sec * S - 1, run: () => void (book[venue] = bid) });
  for (let sec = -120; sec <= 200; sec += 1) {
    const at = T0 + sec * S;
    // Kalshi's stream: a change when there is one, and a line a second that it is being heard
    steps.push({ ms: at, run: () => (say("kalshi", at), sink.read("kalshi", KEY, at, 0, "s"), rec.live!.tick(at)) });
    poll("novig", at + 500);
    poll("prophetx", at + 600);
    if (sec % 30 === 0) poll("polymarket_us", at + 100);
  }
  move("kalshi", -60, 53);
  move("prophetx", -59.4, 53);
  move("novig", -57.5, 53);
  move("kalshi", 60, 59);
  move("prophetx", 60.6, 59);
  move("novig", 62.5, 59);
  // (Polymarket US, in no figure, moves late: the record runs as far as its last changed book)
  move("polymarket_us", 150, 59);
  const score = (sec: number, away: number, home: number, period: number, status: string): void => void steps.push({ ms: T0 + sec * S + 50, run: () => sink.score(KEY, { ms: T0 + sec * S + 50, away, home, period, clock: "", status, note: "", situation: "" }) });
  score(-110, 0, 0, 0, "SCHEDULED");
  score(30, 0, 0, 1, "IN_PROGRESS");
  score(200, 101, 99, 4, "FINAL");
  steps.sort((a, b) => a.ms - b.ms);
  for (const step of steps) {
    now = step.ms;
    step.run();
  }
  now += 1;
  rec.stop();
  return { text: readFileSync(join(dir, `${playFileKey(KEY)}.play.jsonl`), "utf8"), events, rec };
}

test("the live engine finds as the readings arrive what the replay finds afterwards, and each message says what it is, where, how old, and what set it off", () => {
  const { text, events } = recorded(tmp("same"));
  const at = (sec: number): number => T0 + sec * S;
  const signals = events.filter((e): e is LiveSignal => e.type === "signal");
  const gaps = events.filter((e): e is LiveGap => e.type === "gap");

  // ---- the same signals and the same gaps as the replay of the same record, to the reading ----
  const parts = analysePlay(parsePlay(text));
  const units = (c: number): number => Math.round(c * 100);
  // (two that open on the same reading are said in the order their sides were read; the replay lists them by venue)
  const inOrder = <T extends unknown[]>(rows: T[]): T[] => rows.sort((a, b) => (a[2] as number) - (b[2] as number) || String(a[0]).localeCompare(String(b[0])) || String(a[1]).localeCompare(String(b[1])));
  assert.deepEqual(
    inOrder(signals.map((s) => [s.venue, s.side, s.at, s.kind, units(s.askCents), units(s.costCents), units(s.fairCents), units(s.edgeCents)])),
    inOrder(parts.signals.map((s) => [s.venue, s.side, s.ms, s.kind, s.ask, s.cost, s.fair, s.edge])),
  );
  assert.deepEqual(
    gaps.map((g) => [g.buyAwayOn, g.buyHomeOn, g.at, units(g.edgeCents)]).sort(),
    parts.locks.map((l) => [l.away, l.home, l.openMs, l.edge]).sort(),
  );
  assert.deepEqual(
    inOrder(signals.map((s) => [s.venue, s.side, s.at - T0, s.kind])),
    [
      // before the start. Kalshi goes up: its other club is now cheaper than the others' middle (it is the one that
      // moved), and Novig's and ProphetX's 51, neither with a fee, are a cent under the middle of 54 and 50 (they
      // are the ones left behind)
      ["kalshi", "home", -60_000, "moved"],
      ["novig", "away", -60_000, "stale"],
      ["prophetx", "away", -60_000, "stale"],
      // ProphetX has followed Kalshi up
      ["prophetx", "home", -59_400, "moved"],
      // and the same again in play, where Novig's 55 costs 56.49 and is under the middle only once both have moved
      ["kalshi", "home", 60_000, "moved"],
      ["prophetx", "away", 60_000, "stale"],
      ["novig", "away", 60_600, "stale"],
      ["prophetx", "home", 60_600, "moved"],
    ],
  );

  // ---- one message, whole ----
  // Before the start Novig's 51 costs 51. Kalshi's middle is 54 and ProphetX's still 50: the middle of the two is 52.
  const stale = signals.find((s) => s.venue === "novig" && s.at === at(-60)) as LiveSignal;
  const { id, seq, ...rest } = stale;
  assert.match(id, /^[a-z0-9]+-[a-z0-9]+$/);
  assert.ok(seq > 0);
  assert.deepEqual(rest, {
    type: "signal",
    at: at(-60),
    game: KEY,
    league: "nba",
    venue: "novig",
    market: "novig-1",
    side: "away",
    team: "DEN",
    kind: "stale",
    askCents: 51,
    contracts: 500,
    costCents: 51,
    fairCents: 52,
    edgeCents: 1,
    // the best price is all this venue's reads give: 500 contracts a cent under the middle, $5
    take: { contracts: 500, toAskCents: 51, avgCostCents: 51, usd: 5, levels: 1, depth: "best" },
    how: "poll",
    readGapMs: 1000,
    // Novig was last asked at -60.5, half a second before Kalshi's change set this off
    ageMs: 500,
    others: [
      { venue: "kalshi", midCents: 54, ageMs: 0, movedAgoMs: 0 },
      // ProphetX was last asked at -60.4, and its middle has been where it is since it was first read
      { venue: "prophetx", midCents: 50, ageMs: 400, movedAgoMs: 59_400 },
    ],
    by: { venue: "kalshi", at: at(-60) },
    score: { away: 0, home: 0, period: 0, clock: "", status: "SCHEDULED", ageMs: 49_950 },
    listeners: 1,
  });
  // on Kalshi the market is the ticker of that club's contract
  assert.deepEqual(
    signals.filter((s) => s.venue === "kalshi").map((s) => [s.side, s.market, s.how, s.readGapMs]),
    [
      ["home", "KXNBAGAME-26DEC11DENGSW-GSW", "stream", 0],
      ["home", "KXNBAGAME-26DEC11DENGSW-GSW", "stream", 0],
    ],
  );
  // Polymarket US, read every 30 seconds, is in no middle and is offered by no signal
  assert.equal(signals.some((s) => s.venue === "polymarket_us" || s.others.some((o) => o.venue === "polymarket_us")), false);

  // ---- the gaps, and one whole: Denver on ProphetX at 55 with no fee, Golden State on Kalshi at 41 with 7% of 41 x 59 (1.70) ----
  assert.deepEqual(
    gaps.map((g) => [g.buyAwayOn, g.buyHomeOn, g.at - T0, g.edgeCents]),
    [
      // before the start Novig's 51 with no fee and ProphetX's 47 are 98
      ["novig", "prophetx", -59_400, 2],
      ["novig", "kalshi", 60_000, 0.81],
      ["prophetx", "kalshi", 60_000, 2.3],
      ["novig", "prophetx", 60_600, 2.51],
    ],
  );
  const gap = gaps.find((g) => g.buyAwayOn === "prophetx" && g.at === at(60)) as LiveGap;
  assert.deepEqual(
    [gap.awayMarket, gap.awayAskCents, gap.awayCostCents, gap.homeMarket, gap.homeAskCents, gap.homeCostCents, gap.edgeCents, gap.contracts, gap.readGapMs, gap.awayAgeMs, gap.homeAgeMs, gap.by, gap.listeners],
    // ProphetX was last asked at 59.6, four tenths of a second before Kalshi's change set this off
    ["prophetx-1", 55, 55, "KXNBAGAME-26DEC11DENGSW-GSW", 41, 42.7, 2.3, 500, 1000, 400, 0, { venue: "kalshi", at: at(60) }, 1],
  );

  // ---- every one that opened was ended, with its life ----
  const ends = events.filter((e) => e.type === "signal_end" || e.type === "gap_end") as Array<{ id: string; lifeMs: number; why: string }>;
  assert.deepEqual(new Set(ends.map((e) => e.id)), new Set([...signals, ...gaps].map((e) => e.id)));
  assert.deepEqual(
    inOrder(signals.map((s) => [s.venue, s.side, s.at, (ends.find((e) => e.id === s.id) as { lifeMs: number }).lifeMs])),
    inOrder(parts.signals.map((s) => [s.venue, s.side, s.ms, s.lifeMs])),
  );
  assert.equal((ends.find((e) => e.id === stale.id) as { why: string }).why, "the offer or the middle moved");

  // ---- the middle, said when it has moved half a cent ----
  const fairs = events.filter((e) => e.type === "fair") as Array<{ at: number; side: Side; team: string; cents: number | null; venues: number }>;
  assert.equal(LIVE_FAIR_STEP, 50);
  assert.deepEqual(
    fairs.map((f) => [f.at - T0, f.team, f.cents, f.venues]),
    [
      // Kalshi and Novig had each been read a second time by -118.5: two venues to make a middle of
      [-118_500, "DEN", 50, 2],
      [-118_500, "GSW", 50, 2],
      // the middle of 54, 50 and 50 is 50 until the second venue moves
      [-59_400, "DEN", 54, 3],
      [-59_400, "GSW", 46, 3],
      [60_600, "DEN", 60, 3],
      [60_600, "GSW", 40, 3],
    ],
  );
});

test("what was sent is in the game's record and is graded from it: followed from when it was sent, against the close and against the result", () => {
  const { text } = recorded(tmp("graded"));
  const lines = text.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => !Array.isArray(l) && l.k === "x");
  // each signal and each gap, and the end of each
  assert.deepEqual(
    lines.reduce<Record<string, number>>((n, l) => ((n[String(l.t)] = (n[String(l.t)] ?? 0) + 1), n), {}),
    { s: 8, se: 8, g: 4, ge: 4 },
  );
  const first = lines.find((l) => l.t === "s" && l.v === "n") as Record<string, unknown>;
  const { id, ...line } = first;
  assert.equal(typeof id, "string");
  // hundredths of a cent and of a contract, as the rest of the file
  assert.deepEqual(line, { k: "x", t: "s", ms: T0 - 60_000, v: "n", s: "a", ask: 5100, qty: 50_000, cost: 5100, fair: 5200, edge: 100, kind: "stale", gap: 1000, age: 500, n: 2, by: "k", to: 1, tq: 50_000, tto: 5100, tavg: 5100, tusd: 5_000_000, tn: 1, tbk: 0 });

  const game = parsePlay(text);
  assert.equal(game.unread, 0);
  assert.deepEqual([game.sent.signals.length, game.sent.gaps.length, game.sent.signals.every((s) => s.endMs !== null), game.sent.gaps.every((g) => g.endMs !== null)], [8, 4, true, true]);

  const parts = analysePlay(game);
  // the close is the middle when the scoreboard first had the game under way; Denver won
  assert.deepEqual([parts.sent.closeAtMs, parts.sent.winner], [T0 + 30_050, "away"]);
  // what was sent is followed exactly as the replay's own finding of the same thing
  const inOrder = <T extends unknown[]>(rows: T[]): T[] => rows.sort((a, b) => (a[2] as number) - (b[2] as number) || String(a[0]).localeCompare(String(b[0])) || String(a[1]).localeCompare(String(b[1])));
  assert.deepEqual(
    inOrder(parts.sent.signals.map((s) => [s.venue, s.side, s.ms, s.kind, s.lifeMs, s.needMs, s.fills])),
    inOrder(parts.signals.map((s) => [s.venue, s.side, s.ms, s.kind, s.lifeMs, s.needMs, s.fills])),
  );
  assert.deepEqual(
    parts.sent.locks.map((l) => [l.away, l.home, l.openMs, l.lifeMs, l.stood, l.after]).sort(),
    parts.locks.map((l) => [l.away, l.home, l.openMs, l.lifeMs, l.stood, l.after]).sort(),
  );

  // Novig's stale 51 before the start, sent at -60.0 and gone at -57.5: 2.5 seconds, read every second.
  //   at once and a quarter second late: it went on standing more than a read past that, so it was there. Bought at 51,
  //   with no fee before the start.
  //   a second and two seconds late it had been read again and was still 51; five seconds late it was 55: gone.
  // Ten seconds after it was bought the middle of all three was 54: +3. The close was 54: +3. Denver won: 100 less 51.
  const stale = parts.sent.signals.find((s) => s.venue === "novig" && s.ms === T0 - 60_000) as (typeof parts.sent.signals)[number];
  assert.deepEqual([stale.heardBy, stale.ageMs, stale.lifeMs, stale.needMs], [1, 500, 2500, 1000]);
  assert.deepEqual(
    stale.fills.map((f) => (typeof f === "object" ? [f.cost, f.toFair[1]] : f)),
    [[5100, 300], [5100, 300], [5100, 300], [5100, 300], "gone"],
  );
  assert.deepEqual(stale.held, { delayMs: 0, cost: 5100, qty: 50_000, close: 300, result: 4900 });
  // the same offer in play costs its 6% of 55 x 45 more: 56.49
  const inPlay = parts.sent.signals.find((s) => s.venue === "novig" && s.ms === T0 + 60_600) as (typeof parts.sent.signals)[number];
  assert.deepEqual(inPlay.held, { delayMs: 0, cost: 5649, qty: 50_000, close: null, result: 4351 });
  // one sent after the game began has no close to beat; the home club lost
  const late = parts.sent.signals.find((s) => s.venue === "kalshi" && s.ms === T0 + 60_000) as (typeof parts.sent.signals)[number];
  assert.deepEqual(late.held, { delayMs: 0, cost: 4270, qty: 50_000, close: null, result: -4270 });
  // ProphetX's 51 was under the middle for 0.6 s and ProphetX is asked every second: whether an order at once
  // would have found it is not known, so it is bought in no figure
  const brief = parts.sent.signals.find((s) => s.venue === "prophetx" && s.ms === T0 - 60_000) as (typeof parts.sent.signals)[number];
  assert.deepEqual([brief.lifeMs, brief.needMs, brief.fills, brief.held], [600, 1000, ["unknown", "unknown", "gone", "gone", "gone"], null]);

  // ---- added up ----
  const sum = summarisePlay([parts]).sent;
  assert.deepEqual([sum.signals, sum.heard, sum.stale.count, sum.moved.count, sum.gaps.count, sum.gaps.heard, sum.gaps.stood], [8, 8, 4, 4, 4, 4, 3]);
  assert.deepEqual(sum.stale.byDelay, summarisePlay([parts]).signals.stale.byDelay);
  // what was on offer under the middle as each was sent: 500 contracts one to three and a half cents under, $75.30
  // in all. None of these venues' sources holds a book, so each is its best price alone
  assert.deepEqual(stale.take, { qty: 50_000, toAsk: 5100, avgCost: 5100, usd: 5_000_000, levels: 1, book: false });
  assert.deepEqual(sum.atEdge, { usd: 75.3, medianUsd: 8.13, fromBook: 0 });
  // a line written before this was kept says nothing of it: the best price it was sent on is all there is to count
  const older = parsePlay(text.split("\n").map((l) => (l.startsWith('{"k":"x"') ? l.replace(/,"tq":\d+,"tto":\d+,"tavg":\d+,"tusd":\d+,"tn":\d+,"tbk":\d+/, "") : l)).join("\n"));
  assert.deepEqual([older.sent.signals.length, older.sent.signals.every((x) => x.take === null)], [8, true]);
  assert.deepEqual(summarisePlay([analysePlay(older)]).sent, summarisePlay([parts]).sent);
  assert.deepEqual(sum.gaps.byDelay, summarisePlay([parts]).locks.byDelay);
  // stale, held: Novig's two (ProphetX's two are not known), both Denver, who won. One was sent before the start.
  //   51 before and 56.49 in play: 49 and 43.51 a contract, 100 contracts each: 46.26 give or take 2.75, $92.51.
  assert.deepEqual(sum.held.stale, { bought: 2, close: { count: 1, meanCents: 3, aheadShare: 1 }, result: { count: 2, won: 2, meanCents: 46.26, seCents: 2.75, usd: 92.51 } });
  // moved, held: Golden State four times, who lost. Two were sent before the start, at 48.75 and 47, and the close was 46.
  assert.deepEqual(sum.held.moved, { bought: 4, close: { count: 2, meanCents: -1.87, aheadShare: 0 }, result: { count: 4, won: 0, meanCents: -44.86, seCents: 1.81, usd: -179.45 } });
  // the gaps: three stood; a second late three of four were still gaps, two seconds late one, five none
  assert.deepEqual(sum.gaps.byDelay.map((r) => [r.delayMs, r.known, r.stillThere]), [[0, 3, 3], [250, 3, 3], [1000, 4, 3], [2000, 4, 1], [5000, 4, 0]]);

  // ---- and for a reader ----
  const view = playView(parts) as { sent: { closeAt: string; winner: string; signals: Array<Record<string, unknown>>; gaps: Array<Record<string, unknown>> } };
  assert.deepEqual([view.sent.closeAt, view.sent.winner, view.sent.signals.length, view.sent.gaps.length], [new Date(T0 + 30_050).toISOString(), "away", 8, 4]);
  const shown = view.sent.signals.find((s) => s.venue === "novig") as Record<string, unknown>;
  assert.deepEqual(view.sent.gaps.map((g) => [g.buyAwayOn, g.buyHomeOn, g.edgeCents, g.stood, g.heardBy]), [["novig", "prophetx", 2, true, 1], ["novig", "kalshi", 0.81, true, 1], ["prophetx", "kalshi", 2.3, false, 1], ["novig", "prophetx", 2.51, true, 1]]);
  assert.deepEqual(
    [shown.at, shown.kind, shown.askCents, shown.costCents, shown.othersMiddleCents, shown.underCents, shown.bookAgeMs, shown.heardBy, shown.held],
    [new Date(T0 - 60_000).toISOString(), "stale", 51, 51, 52, 1, 500, 1, { delayMs: 0, costCents: 51, closeCents: 3, resultCents: 49 }],
  );

  // ---- the fee before the start: kept from the head that named it, and used until the scheduled start ----
  const later = parsePlay(`${text}${JSON.stringify({ k: "g", v: 2, ...HEAD, venues: { ...HEAD.venues, novig: { id: "novig-1", fee: { theta: 0.06 } } } })}\n`);
  assert.deepEqual(later.head?.venues.novig, { id: "novig-1", fee: { theta: 0.06 }, feePre: { theta: 0 } });
  assert.deepEqual([playFeeAt(later.head, "novig", T0 - 1), playFeeAt(later.head, "novig", T0), playFeeAt(later.head, "kalshi", T0 - 1), playFeeAt(later.head, "cryptocom", T0), playFeeAt(null, "novig", T0)], [{ theta: 0 }, { theta: 0.06 }, { theta: 0.07 }, { theta: 0 }, { theta: 0 }]);
  assert.deepEqual(analysePlay(later).sent.signals.map((x) => x.held), parts.sent.signals.map((x) => x.held));

  // a record with nothing sent (the engine off) has an empty grade, and a line of a kind not known is counted and passed over
  const off = analysePlay(parsePlay(`${text.split("\n").filter((l) => !l.startsWith('{"k":"x"')).join("\n")}\n{"k":"x","t":"zz","id":"1"}\n`));
  assert.deepEqual([off.sent.signals, off.sent.locks, off.notes], [[], [], ["1 line of the file could not be read and was passed over."]]);
  assert.deepEqual([summarisePlay([off]).sent.signals, summarisePlay([off]).sent.held.stale.bought], [0, 0]);
});

test("only what is known at the moment is used: a venue counts once it has been read twice inside five seconds, drops out five seconds after its last read, and a signal that comes straight back is the same signal", () => {
  const lines: LiveLine[] = [];
  let now = T0;
  const live = new PlayLive({ now: () => now, record: (_key, line) => void lines.push(line), ...EVERY });
  const events: LiveEvent[] = [];
  live.listen((e) => void events.push(e));
  live.games([HEAD], T0);
  const q = (bid: number, ask: number) => ({ bid: bid * 100, bidQty: 10_000, ask: ask * 100, askQty: 10_000 });
  const both = (venue: Venue, ms: number, bid: number, ask: number): void => {
    live.quote(venue, KEY, "away", ms, 0, q(bid, ask));
    live.quote(venue, KEY, "home", ms, 0, q(100 - ask, 100 - bid));
  };
  const read = (venue: Venue, ms: number): void => live.read(venue, KEY, ms, "p");
  // Novig's offer of Denver and Denver's middle are followed; the same books make other signals and gaps, counted at the end
  const mine = (): LiveEvent[] => events.filter((e) => ((e.type === "signal" || e.type === "signal_end") && e.venue === "novig" && e.side === "away") || (e.type === "fair" && e.side === "away"));
  const kinds = (): string[] => mine().map((e) => e.type);
  const at = (sec: number): number => T0 + sec * S;

  // three venues, Novig far under the other two, each read once: none counts yet, nothing is said
  both("kalshi", at(0), 55, 57);
  both("prophetx", at(0), 55, 57);
  both("novig", at(0), 49, 51);
  for (const v of ["kalshi", "prophetx", "novig"] as Venue[]) read(v, at(0));
  assert.deepEqual(kinds(), []);
  // a second read of two of them six seconds on is too far from the first to count
  read("kalshi", at(6));
  read("prophetx", at(6));
  assert.deepEqual(kinds(), []);
  // a second later both have two reads inside five seconds: a middle. Novig, read once seven seconds ago, is not offered
  read("kalshi", at(7));
  read("prophetx", at(7));
  assert.deepEqual(kinds(), ["fair"]);
  // Novig read twice a second apart: it counts, and its offer is under the others
  read("novig", at(7.5));
  read("novig", at(8.5));
  assert.deepEqual(kinds(), ["fair", "signal"]);
  const first = mine()[1] as LiveSignal;
  // it had been counted for no time at all: nothing says its offer came down, so it is not called "moved"
  assert.deepEqual([first.kind, first.by, first.listeners, first.readGapMs, first.ageMs], ["stale", null, 1, 1000, 0]);

  // the offer goes and is back a second later: its end was said, and it is not said again at once, since a
  // price at the edge would be said many times a second. It is still there five seconds after it ended: said then
  both("novig", at(9), 55, 57);
  both("novig", at(10), 49, 51);
  for (const sec of [10.5, 11.5, 12.5, 13.5]) for (const v of ["kalshi", "prophetx", "novig"] as Venue[]) read(v, at(sec));
  assert.deepEqual(kinds().slice(2), ["signal_end"]);
  for (const sec of [14.5, 15.5]) for (const v of ["kalshi", "prophetx", "novig"] as Venue[]) read(v, at(sec));
  // (its own offer came down into it 4.5 seconds before: inside the five that make it the venue that moved)
  assert.deepEqual([kinds().slice(3), (mine()[3] as LiveSignal).at, (mine()[3] as LiveSignal).kind], [["signal"], at(14.5), "moved"]);
  // gone, and back after more than five seconds: a new one at once, and this time its own offer came down into it
  both("novig", at(15.6), 55, 57);
  for (const sec of [16.5, 17.5, 18.5, 19.5, 20.5, 21.5]) for (const v of ["kalshi", "prophetx", "novig"] as Venue[]) read(v, at(sec));
  both("novig", at(21.6), 49, 51);
  assert.deepEqual(kinds().slice(4), ["signal_end", "signal"]);
  assert.deepEqual([(mine()[5] as LiveSignal).kind, (mine()[5] as LiveSignal).at], ["moved", at(21.6)]);

  // Kalshi stops being read. Five seconds after its last read it no longer counts: the middle is now of ProphetX
  // and Novig alone (53), and with one other venue there is nothing for Novig's offer to be under
  for (const sec of [22.5, 23.5, 24.5, 25.5, 26.5]) for (const v of ["prophetx", "novig"] as Venue[]) read(v, at(sec));
  assert.equal(kinds().length, 6);
  now = at(26.6);
  live.tick();
  assert.deepEqual(kinds().slice(6), ["fair", "signal_end"]);
  const [gone, end] = mine().slice(6) as [{ cents: number | null }, { why: string; lifeMs: number }];
  assert.deepEqual([gone.cents, end.why, end.lifeMs], [53, "too few other venues are being read to make a middle", 5_000]);

  // Kalshi is read again, and Novig's offer is under the middle again: said when five seconds are up, as before
  for (const sec of [27.5, 28.5, 29.5, 30.5, 31.5]) for (const v of ["kalshi", "prophetx", "novig"] as Venue[]) read(v, at(sec));
  assert.deepEqual(kinds().slice(8), ["fair"]);
  for (const v of ["kalshi", "prophetx", "novig"] as Venue[]) read(v, at(32.5));
  assert.deepEqual([kinds().slice(8), (mine()[9] as LiveSignal).at, (mine()[9] as LiveSignal).kind], [["fair", "signal"], at(32.5), "stale"]);

  // a venue whose own reads stop is said to be that, five seconds after its last
  for (const sec of [33.5, 34.5, 35.5, 36.5, 37.5]) for (const v of ["kalshi", "prophetx"] as Venue[]) read(v, at(sec));
  assert.equal(kinds().length, 10);
  for (const v of ["kalshi", "prophetx"] as Venue[]) read(v, at(38.5));
  assert.deepEqual([(mine()[10] as { type: string }).type, (mine()[10] as { why: string }).why, (mine()[10] as { lifeMs: number }).lifeMs], ["signal_end", "the venue is no longer being read", 6_000]);

  // a book that dropped is not known: what rested on it ends there
  for (const sec of [39.5, 40.5, 41.5, 42.5, 43.5]) for (const v of ["kalshi", "prophetx", "novig"] as Venue[]) read(v, at(sec));
  assert.deepEqual([kinds().slice(11), (mine()[11] as LiveSignal).at], [["signal"], at(43.5)]);
  live.hole("novig", KEY, at(44));
  assert.deepEqual([(mine()[12] as { type: string }).type, (mine()[12] as { why: string }).why], ["signal_end", "the venue's book is not known, or it has no offer"]);
  assert.equal(live.open().some((e) => e.type === "signal" && e.venue === "novig"), false);

  // a game no longer read ends what was open on it, in its record
  // (Novig's book is back half a second after it dropped. It does not count on the strength of the reads before
  // the hole: what arrives first may be a stream's venue falling back to a copy many seconds old. Read twice
  // again, it counts, and the two gaps it makes with the others' Golden State are open at once)
  both("novig", at(44.5), 49, 51);
  assert.equal((live.health() as { openNow: number }).openNow, 0);
  read("novig", at(44.6));
  assert.equal((live.health() as { openNow: number }).openNow, 0);
  read("novig", at(45.5));
  const before = live.health() as { games: number; openNow: number };
  assert.deepEqual([before.games, before.openNow, live.open().map((e) => e.type)], [1, 2, ["gap", "gap"]]);
  live.games([], at(46));
  assert.deepEqual([live.open().length, (events[events.length - 1] as { why: string }).why, ["se", "ge"].includes(String(lines[lines.length - 1].t))], [0, "the game is no longer read", true]);
  // every start in the record has its end
  const count = (t: string): number => lines.filter((l) => l.t === t).length;
  assert.deepEqual([count("s") > 4, count("s"), count("g")], [true, count("se"), count("ge")]);
  // and a reading of a game that is not being read is nothing
  both("novig", at(47), 49, 51);
  assert.deepEqual(live.board(at(47)), []);

  // what it says of itself
  const health = live.health() as { games: number; listeners: number; sinceStart: { signals: number; gaps: number }; openNow: number; work: { readings: number; meanMicros: number } };
  assert.deepEqual([health.games, health.listeners, health.sinceStart.signals, health.openNow], [0, 1, count("s"), 0]);
  assert.ok(health.work.readings > 50 && health.work.meanMicros < 5_000);
});

test("a recorded game put through the engine sends what it would have sent as it was played", () => {
  const { text, events } = recorded(tmp("through"));
  const game = parsePlay(text);
  const again = playThrough(game, EVERY);
  const said = (list: LiveEvent[]): unknown[] => list.filter((e): e is LiveSignal => e.type === "signal").map((s) => [s.venue, s.side, s.at, s.kind, s.askCents, s.costCents, s.fairCents]);
  assert.deepEqual(said(again.events), said(events));
  assert.equal(again.events.filter((e) => e.type === "gap").length, events.filter((e) => e.type === "gap").length);
  // a file with no head is no game
  assert.deepEqual(playThrough(parsePlay("")).events, []);
});

test("by itself the engine sends only for the venues an order can be placed on, and only what is worth sending: every price still under the middle is counted, down the venue's book", () => {
  const lines: LiveLine[] = [];
  let now = T0;
  // Kalshi's offers of Denver, best first, as its source holds them: hundredths of a cent and of a contract
  let book: Array<{ ask: number; qty: number }> | null = null;
  const asked: string[] = [];
  const live = new PlayLive({ now: () => now, record: (_key, line) => void lines.push(line), depth: (venue, key, side) => (asked.push(`${venue} ${side}`), venue === "kalshi" && key === KEY && side === "away" ? book : null) });
  assert.deepEqual(live.sends, { tradable: ["kalshi", "polymarket_us"], minUsd: 10 });
  const events: LiveEvent[] = [];
  live.listen((e) => void events.push(e));
  live.games([HEAD], T0);
  const said = (): LiveEvent[] => events.filter((e) => e.type !== "fair");
  const held = (): number => (live.health() as { sinceStart: { heldBackSmall: number } }).sinceStart.heldBackSmall;
  const books: Partial<Record<Venue, { bid: number; contracts: number }>> = {};
  // a second of the game: each venue's book as it stands, and a read of it
  const second = (sec: number, change: Partial<Record<Venue, { bid: number; contracts: number }>> = {}): void => {
    now = T0 + sec * S;
    Object.assign(books, change);
    for (const [venue, b] of Object.entries(books) as Array<[Venue, { bid: number; contracts: number }]>) {
      live.quote(venue, KEY, "away", now, 0, { bid: b.bid * 100, bidQty: b.contracts * 100, ask: (b.bid + 2) * 100, askQty: b.contracts * 100 });
      live.quote(venue, KEY, "home", now, 0, { bid: (98 - b.bid) * 100, bidQty: b.contracts * 100, ask: (100 - b.bid) * 100, askQty: b.contracts * 100 });
      live.read(venue, KEY, now, "p");
    }
  };

  // Novig six cents under the other two, and ProphetX's Golden State with Novig's Denver under a dollar: with every
  // venue one to send for this is signals and gaps (the test above). No order can be placed on either: nothing is sent
  second(0, { kalshi: { bid: 55, contracts: 100 }, prophetx: { bid: 55, contracts: 100 }, novig: { bid: 49, contracts: 100 } });
  second(1);
  assert.deepEqual([said(), held(), asked], [[], 0, []]);
  // and yet all three make the middle
  assert.deepEqual((live.board(now) as Array<{ fair: unknown }>)[0].fair, { awayCents: 56, homeCents: 44, venues: 3 });

  // Kalshi's offer of Denver comes down to 51 while the other two are at 55/57: with its fee it costs 52.75, 3.25
  // under their middle of 56. But 30 contracts of that is 98 cents on offer: not worth a message. Held back, once
  second(2, { novig: { bid: 55, contracts: 100 }, kalshi: { bid: 49, contracts: 30 } });
  assert.deepEqual([said(), held()], [[], 1]);
  // its book is asked for as soon as there is something to size, and holds more under the middle: 50 at 52 (2.25
  // under) and 100 at 53 (1.25 under). $3.35 in all: still held back, and counted once
  book = [{ ask: 5100, qty: 3_000 }, { ask: 5200, qty: 5_000 }, { ask: 5300, qty: 10_000 }, { ask: 5400, qty: 20_000 }];
  second(3);
  assert.deepEqual([said(), held(), asked.includes("kalshi away")], [[], 1, true]);
  // ten times the size. The best price alone is $9.75, under the least; with the two prices below it that are
  // still a cent under the middle it is $33.50. 54 costs 55.74, a quarter of a cent under: not counted
  book = [{ ask: 5100, qty: 30_000 }, { ask: 5200, qty: 50_000 }, { ask: 5300, qty: 100_000 }, { ask: 5400, qty: 200_000 }, { ask: 5600, qty: 500_000 }];
  second(4, { kalshi: { bid: 49, contracts: 300 } });
  assert.deepEqual(said().map((e) => e.type), ["signal"]);
  const first = said()[0] as LiveSignal;
  assert.deepEqual(
    [first.venue, first.side, first.askCents, first.contracts, first.costCents, first.fairCents, first.edgeCents, first.others.map((o) => o.venue).sort()],
    ["kalshi", "away", 51, 300, 52.75, 56, 3.25, ["novig", "prophetx"]],
  );
  assert.deepEqual(first.take, { contracts: 1_800, toAskCents: 53, avgCostCents: 54.14, usd: 33.5, levels: 3, depth: "book" });
  // in the game's record, in its units
  const line = lines.find((l) => l.t === "s") as Record<string, unknown>;
  assert.deepEqual([line.qty, line.tq, line.tto, line.tavg, line.tusd, line.tn, line.tbk], [30_000, 180_000, 5300, 5414, 33_500_000, 3, 1]);

  // gone, and back six seconds on with 400 at 51. The book the source holds has another best price (it is a
  // moment behind, or ahead): it is not the book this offer was read from, so the best price alone is counted
  second(5, { kalshi: { bid: 55, contracts: 100 } });
  for (const sec of [6, 7, 8, 9, 10]) second(sec);
  book = [{ ask: 5200, qty: 900_000 }];
  second(11, { kalshi: { bid: 49, contracts: 400 } });
  assert.deepEqual(said().map((e) => e.type), ["signal", "signal_end", "signal"]);
  assert.deepEqual((said()[2] as LiveSignal).take, { contracts: 400, toAskCents: 51, avgCostCents: 52.75, usd: 13, levels: 1, depth: "best" });

  // Polymarket US read every second counts as any venue does. Its Golden State at 44 costs 46.35 and Kalshi's
  // Denver 52.75: 0.9 of a cent under a dollar for the pair. 400 pairs of that is $3.60: held back
  second(12, { polymarket_us: { bid: 56, contracts: 400 } });
  second(13);
  assert.deepEqual([said().length, held()], [3, 2]);
  // 2,000 on each side is $18: sent, and sized at the best prices (a pair is not walked down two books)
  second(14, { kalshi: { bid: 49, contracts: 2_000 }, polymarket_us: { bid: 56, contracts: 2_000 } });
  assert.deepEqual(said().slice(3).map((e) => e.type), ["gap"]);
  const gap = said()[3] as LiveGap;
  assert.deepEqual([gap.buyAwayOn, gap.buyHomeOn, gap.awayCostCents, gap.homeCostCents, gap.edgeCents, gap.contracts, gap.usd], ["kalshi", "polymarket_us", 52.75, 46.35, 0.9, 2_000, 18]);
  // the same books hold wider gaps with a leg no order can be placed on (Kalshi's Denver with ProphetX's Golden
  // State at 45 is 2.25 under a dollar): none of them was sent, and nothing was sent for Novig or ProphetX at all
  const venuesOf = (e: LiveEvent): Venue[] => (e.type === "signal" || e.type === "signal_end" ? [e.venue] : e.type === "gap" || e.type === "gap_end" ? [e.buyAwayOn, e.buyHomeOn] : []);
  assert.deepEqual([...new Set(events.flatMap(venuesOf))].sort(), ["kalshi", "polymarket_us"]);

  // what it says of itself, and of each venue on the board
  const health = live.health() as { sends: unknown; sinceStart: { signals: number; gaps: number; heldBackSmall: number } };
  assert.deepEqual([health.sends, health.sinceStart.signals, health.sinceStart.gaps, health.sinceStart.heldBackSmall], [{ tradable: ["kalshi", "polymarket_us"], minUsd: 10 }, 2, 1, 2]);
  const board = live.board(now) as Array<{ venues: Array<{ venue: Venue; tradable: boolean; counted: boolean }> }>;
  assert.deepEqual(board[0].venues.map((v) => [v.venue, v.tradable, v.counted]), [["kalshi", true, true], ["polymarket_us", true, true], ["novig", false, true], ["prophetx", false, true]]);

  // a least worth of nothing sends the small ones too, and one venue can be the only one sent for
  const all: LiveEvent[] = [];
  const small = new PlayLive({ now: () => now, tradable: ["kalshi"], minUsd: 0 });
  small.listen((e) => void all.push(e));
  small.games([HEAD], T0);
  for (const sec of [20, 21]) {
    for (const [venue, bid] of [["kalshi", 49], ["prophetx", 55], ["novig", 55], ["polymarket_us", 56]] as Array<[Venue, number]>) {
      small.quote(venue, KEY, "away", T0 + sec * S, 0, { bid: bid * 100, bidQty: 100, ask: (bid + 2) * 100, askQty: 100 });
      small.quote(venue, KEY, "home", T0 + sec * S, 0, { bid: (98 - bid) * 100, bidQty: 100, ask: (100 - bid) * 100, askQty: 100 });
      small.read(venue, KEY, T0 + sec * S, "p");
    }
  }
  const one = all.filter((e): e is LiveSignal => e.type === "signal");
  // one contract 3.25 cents under: three cents on offer. And no gap: its other leg would be on Polymarket US
  assert.deepEqual([one.map((e) => [e.venue, e.side, e.take.contracts, e.take.usd]), all.some((e) => e.type === "gap"), small.sends], [[["kalshi", "away", 1, 0.03]], false, { tradable: ["kalshi"], minUsd: 0 }]);
});

test("the settings of what is sent, the recorder handing the engine Kalshi's book, and a recorded game put through the engine as it now sends", () => {
  // ---- PLAY_TRADABLE_VENUES and PLAY_SIGNAL_MIN_USD ----
  assert.deepEqual(liveSendsFrom({}), { tradable: ["kalshi", "polymarket_us"], minUsd: 10, note: null });
  assert.deepEqual([PLAY_TRADABLE, PLAY_MIN_USD], [["kalshi", "polymarket_us"], 10]);
  assert.deepEqual(liveSendsFrom({ PLAY_TRADABLE_VENUES: " Novig , kalshi ", PLAY_SIGNAL_MIN_USD: "25.5" }), { tradable: ["kalshi", "novig"], minUsd: 25.5, note: null });
  assert.deepEqual(liveSendsFrom({ PLAY_SIGNAL_MIN_USD: "0" }).minUsd, 0);
  // a name that is no venue is said and left out; with none left the engine's own are used, and said
  assert.deepEqual(liveSendsFrom({ PLAY_TRADABLE_VENUES: "kalshi,polymarket" }), { tradable: ["kalshi"], minUsd: 10, note: 'PLAY_TRADABLE_VENUES: "polymarket" is not of kalshi, polymarket_us, novig, prophetx, cryptocom' });
  assert.deepEqual(liveSendsFrom({ PLAY_TRADABLE_VENUES: "poly, draftkings", PLAY_SIGNAL_MIN_USD: "ten" }), {
    tradable: ["kalshi", "polymarket_us"],
    minUsd: 10,
    note: 'PLAY_TRADABLE_VENUES: "poly", "draftkings" are not of kalshi, polymarket_us, novig, prophetx, cryptocom; no venue of it could be read: kalshi, polymarket_us are used; PLAY_SIGNAL_MIN_USD must be a number of dollars from 0 to 1000000: 10 is used',
  });
  assert.equal(liveSendsFrom({ PLAY_SIGNAL_MIN_USD: "-5" }).minUsd, 10);
  const config = playKeeperConfig({ PLAY_RECORDER_KEY: RECORDER_KEY, PLAY_TRADABLE_VENUES: "kalshi", PLAY_SIGNAL_MIN_USD: "50" });
  assert.deepEqual([config.play.live, config.liveNote], [{ tradable: ["kalshi"], minUsd: 50 }, null]);
  assert.equal(playKeeperConfig({ PLAY_RECORDER_KEY: RECORDER_KEY, PLAY_TRADABLE_VENUES: "nowhere" }).liveNote, 'PLAY_TRADABLE_VENUES: "nowhere" is not of kalshi, polymarket_us, novig, prophetx, cryptocom; no venue of it could be read: kalshi, polymarket_us are used');

  // ---- the recorder hands the engine the book its source holds, in the record's units ----
  let now = T0 + 10 * S;
  const kalshi = { ...handSource(), what: "kalshi" as const, asks: (key: string, side: Side) => (key === KEY && side === "away" ? [{ askCents: 51, qty: 300 }, { askCents: 52, qty: 500 }, { askCents: 53, qty: 1_000 }] : null) };
  let sink: PlaySink | null = null;
  kalshi.start = (s: PlaySink) => void (sink = s);
  const rec = new PlayRecorder({ dir: tmp("depth"), now: () => now, log: () => {}, sources: [kalshi], live: true });
  assert.deepEqual(rec.live!.sends, { tradable: ["kalshi", "polymarket_us"], minUsd: 10 });
  const events: LiveEvent[] = [];
  rec.live!.listen((e) => void events.push(e));
  rec.watch([GAME], now);
  rec.start();
  for (const sec of [10, 11]) {
    now = T0 + sec * S;
    for (const [venue, bid, contracts] of [["prophetx", 55, 100], ["novig", 55, 100], ["kalshi", 49, 300]] as Array<[Venue, number, number]>) {
      sink!.quote(venue, KEY, "away", now, 0, { bidCents: bid, bidQty: contracts, askCents: bid + 2, askQty: contracts });
      sink!.quote(venue, KEY, "home", now, 0, { bidCents: 98 - bid, bidQty: contracts, askCents: 100 - bid, askQty: contracts });
      sink!.read(venue, KEY, now, 20, "p");
    }
  }
  rec.stop();
  assert.deepEqual(events.filter((e): e is LiveSignal => e.type === "signal").map((e) => [e.venue, e.side, e.take]), [["kalshi", "away", { contracts: 1_800, toAskCents: 53, avgCostCents: 54.14, usd: 33.5, levels: 3, depth: "book" }]]);

  // ---- a game on file, put through the engine as it sends by itself ----
  const game = parsePlay(recorded(tmp("default")).text);
  const every = playThrough(game, EVERY).events;
  const own = playThrough(game).events;
  const count = (list: LiveEvent[], type: string, venue?: Venue): number => list.filter((e) => e.type === type && (!venue || (e as LiveSignal).venue === venue)).length;
  // of the eight signals, four are Novig's (left behind twice, each club) and four ProphetX's and Kalshi's; the gaps all have a leg on Novig or ProphetX
  assert.deepEqual([count(every, "signal"), count(every, "gap"), count(every, "signal", "novig") + count(every, "signal", "prophetx") > 0], [8, 4, true]);
  assert.deepEqual([count(own, "signal", "novig"), count(own, "signal", "prophetx"), count(own, "gap")], [0, 0, 0]);
  // of Kalshi's two, the first was $6.25 on offer: held back. The second, $16.50, is the one message of the game
  assert.deepEqual(every.filter((e): e is LiveSignal => e.type === "signal" && e.venue === "kalshi").map((e) => e.take.usd), [6.25, 16.5]);
  assert.deepEqual(own.filter((e): e is LiveSignal => e.type === "signal").map((e) => [e.venue, e.side, e.edgeCents, e.take]), [["kalshi", "home", 3.3, { contracts: 500, toAskCents: 41, avgCostCents: 42.7, usd: 16.5, levels: 1, depth: "best" }]]);
  assert.equal((playThrough(game).live.health() as { sinceStart: { heldBackSmall: number } }).sinceStart.heldBackSmall, 1);
  // the middle is the same with either: every venue read goes into it
  const fairs = (list: LiveEvent[]): unknown[] => list.filter((e) => e.type === "fair").map((e) => [(e as { at: number }).at, (e as { cents: number }).cents, (e as { venues: number }).venues]);
  assert.deepEqual(fairs(own), fairs(every));
});

interface Heard {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  events: Array<{ id: string; event: string; data: Record<string, unknown> }>;
  body: string;
  close: () => void;
  until: (what: string, ok: () => boolean) => Promise<void>;
}

/** Ask the service over a real socket and keep what it sends. */
function hear(port: number, path: string, headers: Record<string, string> = {}): Promise<Heard> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers }, (res) => {
      const out: Heard = {
        status: res.statusCode ?? 0,
        headers: res.headers,
        events: [],
        body: "",
        close: () => req.destroy(),
        until: async (what, ok) => {
          const t0 = Date.now();
          while (!ok()) {
            if (Date.now() - t0 > 4000) throw new Error(`timed out waiting for ${what}`);
            await new Promise((r) => setTimeout(r, 5));
          }
        },
      };
      let rest = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        out.body += chunk;
        rest += chunk;
        for (let cut = rest.indexOf("\n\n"); cut >= 0; cut = rest.indexOf("\n\n")) {
          const block = rest.slice(0, cut);
          rest = rest.slice(cut + 2);
          const field = (name: string): string => (new RegExp(`^${name}: (.*)$`, "m").exec(block)?.[1] ?? "");
          if (field("event")) out.events.push({ id: field("id"), event: field("event"), data: JSON.parse(field("data")) as Record<string, unknown> });
        }
      });
      res.on("error", () => {});
      resolve(out);
    });
    req.on("error", reject);
    req.end();
  });
}

test("the stream: open to the recorder's key and to the signals key, which opens nothing else; each event as it is found, a beat between, what was missed on coming back, and only what was asked for", async (t) => {
  const dataDir = tmp("stream");
  let now = T0 - 60 * S;
  const src = handSource();
  const keeper = new PlayKeeper({ dataDir, play: { sources: [src], live: EVERY }, cryptocomFee: { theta: 0, flatCents: 2 }, cryptocom: { source: null }, now: () => now, log: () => {}, board: async (_n, health) => ((health.kalshi = { ok: true }), [GAME]) });
  await keeper.cycle(now);
  keeper.recorder.start();
  const config = { key: RECORDER_KEY, keyNote: null, signalsKey: SIGNALS_KEY, signalsKeyNote: null };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => playKeeperRoute(keeper, config, req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  t.after(() => {
    keeper.stop();
    server.closeAllConnections();
    server.close();
  });
  const sink = src.sink as PlaySink;
  const say = (venue: Venue, bid: number): void => {
    sink.quote(venue, KEY, "away", now, 0, { bidCents: bid, bidQty: 500, askCents: bid + 2, askQty: 500 });
    sink.quote(venue, KEY, "home", now, 0, { bidCents: 98 - bid, bidQty: 500, askCents: 100 - bid, askQty: 500 });
    sink.read(venue, KEY, now, 30, "p");
  };
  const second = (books: Partial<Record<Venue, number>>): void => {
    now += S;
    for (const [venue, bid] of Object.entries(books)) say(venue as Venue, bid as number);
  };

  // ---- who may listen ----
  for (const path of ["/api/play/stream", "/api/play/live", "/api/play/stream?k=wrong", `/api/play/live?k=${"x".repeat(RECORDER_KEY.length)}`]) {
    const r = await hear(port, path);
    assert.deepEqual([path, r.status], [path, 404]);
    r.close();
  }
  // the signals key opens the live state and the stream, and not the page, the files or the replays
  for (const path of ["/play", "/api/play", "/api/play/summary", `/api/play/file?key=${KEY}`, `/api/play/game?key=${KEY}`]) {
    const r = await hear(port, path, { "x-play-key": SIGNALS_KEY });
    assert.deepEqual([path, r.status], [path, 404]);
    r.close();
  }
  const state = await hear(port, `/api/play/live?k=${SIGNALS_KEY}`);
  await state.until("the live state", () => state.body.endsWith("}"));
  assert.equal(state.status, 200);
  assert.doesNotMatch(state.body, new RegExp(`${SIGNALS_KEY}|${RECORDER_KEY}`));
  const owner = await hear(port, "/api/play/live", { "x-play-key": RECORDER_KEY });
  assert.equal(owner.status, 200);
  // a request the stream cannot read is refused in words
  const bad = await hear(port, `/api/play/stream?k=${SIGNALS_KEY}&types=signal,orders`);
  await bad.until("the refusal", () => bad.body.endsWith("}"));
  assert.deepEqual([bad.status, (JSON.parse(bad.body) as { error: string }).error], [400, 'types must be of signal, signal_end, gap, gap_end, fair; "orders" is none of them.']);
  assert.ok("error" in narrowFrom(new URLSearchParams("venue=nowhere")) && "error" in narrowFrom(new URLSearchParams("min=-1")));
  assert.deepEqual([(narrowFrom(new URLSearchParams("usd=50")) as { minUsd: number }).minUsd, (narrowFrom(new URLSearchParams("")) as { minUsd: number }).minUsd], [50, 0]);
  assert.deepEqual([narrowFrom(new URLSearchParams("usd=-1")), narrowFrom(new URLSearchParams("usd=lots"))], [{ error: "usd must be a number of dollars from 0 to 1000000." }, { error: "usd must be a number of dollars from 0 to 1000000." }]);

  // ---- a listener, from before anything has happened ----
  const ted = await hear(port, "/api/play/stream", { "x-play-key": SIGNALS_KEY });
  assert.deepEqual([ted.status, ted.headers["content-type"], ted.headers["cache-control"], ted.headers["x-accel-buffering"]], [200, "text/event-stream; charset=utf-8", "no-store, no-transform", "no"]);
  await ted.until("hello", () => ted.events.length === 1);
  const hello = ted.events[0];
  assert.deepEqual([hello.event, hello.id, hello.data.boot, hello.data.open, (hello.data.rules as { signalCents: number }).signalCents], ["hello", "", keeper.recorder.live!.boot, [], PLAY_RULES.signalCents]);
  assert.match(String(hello.data.label), /paper only/);
  // what this engine sends for is said to each listener as it connects (here every venue, and of any size)
  assert.deepEqual(hello.data.sends, { tradable: [...VENUES], minUsd: 0 });

  // two seconds of three venues at one price, then two of them up and Novig left behind. It is before the start,
  // so Novig's 51 costs 51: under the middle of Kalshi's 56 and ProphetX's 50 as soon as Kalshi has moved
  second({ kalshi: 49, prophetx: 49, novig: 49 });
  second({ kalshi: 49, prophetx: 49, novig: 49 });
  second({ kalshi: 55, prophetx: 55, novig: 49 });
  await ted.until("the signal", () => ted.events.some((e) => e.event === "signal" && e.data.venue === "novig"));
  const sent = ted.events.find((e) => e.event === "signal" && e.data.venue === "novig") as Heard["events"][number];
  const boot = keeper.recorder.live!.boot;
  assert.equal(sent.id, `${boot}-${sent.data.seq as number}`);
  assert.deepEqual([sent.data.game, sent.data.side, sent.data.team, sent.data.kind, sent.data.askCents, sent.data.costCents, sent.data.fairCents, sent.data.edgeCents, sent.data.listeners], [KEY, "away", "DEN", "stale", 51, 51, 53, 2, 1]);
  // the same is there to be asked for
  const asked = await hear(port, `/api/play/live?k=${SIGNALS_KEY}`);
  await asked.until("the live state", () => asked.body.endsWith("}"));
  const body = JSON.parse(asked.body) as { ok: boolean; boot: number; stream: { listeners: number }; open: Array<{ id: string }>; games: Array<{ game: string; fair: { awayCents: number }; venues: Array<{ venue: string; counted: boolean; away: { askCents: number; costCents: number } }> }> };
  assert.deepEqual((body as unknown as { sends: unknown }).sends, { tradable: [...VENUES], minUsd: 0 });
  assert.deepEqual([body.ok, body.boot, body.stream.listeners, body.games.length, body.games[0].game, body.games[0].fair.awayCents], [true, boot, 1, 1, KEY, 56]);
  assert.ok(body.open.some((o) => o.id === sent.data.id));
  assert.deepEqual(body.games[0].venues.map((v) => [v.venue, v.counted, v.away.askCents, v.away.costCents]), [["kalshi", true, 57, 58.72], ["novig", true, 51, 51], ["prophetx", true, 57, 57]]);
  // ---- the hedge of a position, worked on the books held at this moment (playHedge.ts) ----
  // 100 of DEN held on Kalshi at 50¢, a $50 stake. Kalshi and ProphetX are 55 bid and offer GSW at 45; Novig offers GSW at 51.
  // Every venue is one to send for here, so each is a route: GSW bought on ProphetX (no fee) is worth 55¢ a contract of DEN,
  // Kalshi's 55 bid 53.26 after 7% x 0.55 x 0.45 = 1.7325, up to 1.74. $50 / 55¢ = 90.9, so 91 contracts: $50.05, and 9 ride
  const hedge = await hear(port, `/api/play/hedge?k=${SIGNALS_KEY}&key=${KEY}&venue=kalshi&side=DEN&contracts=100&cost=50`);
  await hedge.until("the hedge", () => hedge.body.endsWith("}"));
  const plan = JSON.parse(hedge.body) as { ok: boolean; label: string; game: { key: string; begun: boolean }; fairCents: number; now: { bidCents: number }; whatToDo: string[]; routes: Array<{ how: string; venue: string; netCents: number }>; stakeBackNow: { legs: Array<Record<string, unknown>>; ifLosesUsd: number; ifWinsUsd: number; givenUpAgainstFairUsd: number }; restInstead: { restAtCents: number; netCents: number; contracts: number }; ladder: Array<{ restAtCents: number; thereNow: boolean }> };
  assert.deepEqual([hedge.status, plan.ok, plan.game, plan.fairCents, plan.now.bidCents], [200, true, { key: KEY, away: "DEN", home: "GSW", begun: false }, 56, 55]);
  assert.match(plan.label, /No order is placed and no position is kept/);
  assert.deepEqual(plan.routes.map((r) => [r.how, r.venue, r.netCents]), [["buy_other", "prophetx", 55], ["sell", "kalshi", 53.26], ["buy_other", "kalshi", 53.26], ["buy_other", "novig", 49]]);
  assert.deepEqual(plan.stakeBackNow.legs, [{ how: "buy_other", venue: "prophetx", priceCents: 45, netCents: 55, contracts: 91 }]);
  // against the fair price of 56 that gives up 91 x 1¢. Resting on Kalshi instead: 57 fetches 56.57 after the maker's 0.43, so 89 contracts
  assert.deepEqual([plan.stakeBackNow.ifLosesUsd, plan.stakeBackNow.ifWinsUsd, plan.stakeBackNow.givenUpAgainstFairUsd, plan.restInstead], [0.05, 9.05, 0.91, { ...plan.restInstead, restAtCents: 57, netCents: 56.57, contracts: 89 }]);
  // half the win kept needs 100 / 1.5 = 66.67 net: 68. A quarter needs 57.14: 58. The bid is at neither
  assert.deepEqual(plan.ladder.map((r) => [r.restAtCents, r.thereNow]), [[58, false], [68, false], [81, false]]);
  assert.match(plan.whatToDo.join(" "), /A sharp rests it instead: 89 contracts offered at 57¢ on Kalshi/);
  // its page, with the form; a request that does not read is refused in words, and a game not being read is not found
  const hedgePage = await hear(port, `/play/hedge?k=${SIGNALS_KEY}&key=${KEY}&venue=kalshi&side=DEN&contracts=100&cost=50`);
  await hedgePage.until("the hedge page", () => hedgePage.body.endsWith("</html>"));
  assert.equal(hedgePage.status, 200);
  assert.match(hedgePage.body, /<h2>100 of DEN on Kalshi at 50¢<\/h2>/);
  assert.doesNotMatch(hedgePage.body, new RegExp(RECORDER_KEY));
  const hedgeForm = await hear(port, `/play/hedge?k=${SIGNALS_KEY}`);
  await hedgeForm.until("the hedge form", () => hedgeForm.body.endsWith("</html>"));
  assert.deepEqual([hedgeForm.status, /DEN at GSW/.test(hedgeForm.body), /class="bad"/.test(hedgeForm.body)], [200, true, false]);
  for (const [path, status, error] of [
    [`/api/play/hedge?k=${SIGNALS_KEY}&key=${KEY}&venue=kalshi&side=DEN&contracts=100&cost=0`, 400, /cost must be what one contract cost in cents/],
    [`/api/play/hedge?k=${SIGNALS_KEY}&key=nba:LAL:BOS:2026-12-11&venue=kalshi&side=away&contracts=100&cost=50`, 404, /That game is not being read now/],
    [`/api/play/hedge?key=${KEY}&venue=kalshi&side=DEN&contracts=100&cost=50`, 404, /^not found$/],
  ] as Array<[string, number, RegExp]>) {
    const r = await hear(port, path);
    await r.until("the refusal", () => r.body.endsWith("}") || r.body === "not found");
    assert.equal(r.status, status);
    assert.match(r.status === 404 && r.body === "not found" ? r.body : (JSON.parse(r.body) as { error: string }).error, error);
    r.close();
  }

  // /healthz, which is open, says the engine is on and who is listening, and never a key
  const health = await hear(port, "/healthz");
  await health.until("health", () => health.body.endsWith("}"));
  const h = JSON.parse(health.body) as { live: { games: number; listeners: number; stream: { listeners: number; opened: number } }; signalsKey: string };
  assert.deepEqual([h.live.games, h.live.listeners, h.live.stream.listeners, h.signalsKey], [1, 1, 1, "set: it opens the live state, the stream and the hedge only"]);
  assert.doesNotMatch(health.body, new RegExp(`${SIGNALS_KEY}|${RECORDER_KEY}`));

  // ---- cut off, and back with the last id it had: what it missed, and no more ----
  const lastId = ted.events[ted.events.length - 1].id;
  ted.close();
  await ted.until("the listener to be gone", () => (keeper.pages.stream!.health() as { listeners: number }).listeners === 0);
  second({ kalshi: 55, prophetx: 55, novig: 55 });
  const back = await hear(port, "/api/play/stream", { "x-play-key": SIGNALS_KEY, "last-event-id": lastId });
  await back.until("what was missed", () => back.events.some((e) => e.event === "signal_end" && e.data.id === sent.data.id));
  assert.deepEqual([back.events[0].event, back.events[0].data.sameRun, back.events[0].data.open], ["hello", true, []]);
  assert.ok(back.events.slice(1).every((e) => Number(e.id.split("-")[1]) > Number(lastId.split("-")[1])));
  assert.equal(back.events.some((e) => e.event === "signal" && e.data.id === sent.data.id), false);
  // under another run's id everything kept is sent: the count began again
  const other = await hear(port, `/api/play/stream?k=${SIGNALS_KEY}&after=1-999999`);
  await other.until("everything kept", () => other.events.some((e) => e.event === "signal" && e.data.id === sent.data.id));
  assert.equal(other.events[0].data.sameRun, false);
  other.close();

  // ---- narrowed: one venue's signals of a cent and a half or more, and their ends; a new listener is told what is open ----
  second({ kalshi: 55, prophetx: 55, novig: 55 });
  for (let i = 0; i < 6; i += 1) second({ kalshi: 55, prophetx: 55, novig: 55 });
  second({ kalshi: 61, prophetx: 61, novig: 55 });
  const narrow = await hear(port, `/api/play/stream?k=${SIGNALS_KEY}&types=signal&venue=novig&min=1.5`);
  await narrow.until("hello", () => narrow.events.length === 1);
  assert.deepEqual((narrow.events[0].data.open as Array<{ venue: string; side: string }>).map((o) => [o.venue, o.side]), [["novig", "away"]]);
  // narrowed by what it is worth: Novig's 500 contracts were two cents under the middle when it was sent (Kalshi
  // had moved and ProphetX had not yet), $10 on offer
  assert.deepEqual((narrow.events[0].data.open as Array<{ take: { usd: number } }>).map((o) => o.take.usd), [10]);
  const worth = await hear(port, `/api/play/stream?k=${SIGNALS_KEY}&types=signal,gap&usd=10`);
  const more = await hear(port, `/api/play/stream?k=${SIGNALS_KEY}&types=signal,gap&usd=20`);
  await worth.until("hello", () => worth.events.length === 1);
  await more.until("hello", () => more.events.length === 1);
  const dollars = (h: Heard): number[] => (h.events[0].data.open as Array<{ take?: { usd: number }; usd?: number }>).map((o) => o.take?.usd ?? (o.usd as number));
  assert.deepEqual([dollars(worth).every((x) => x >= 10), dollars(worth).includes(10), dollars(more).every((x) => x >= 20), dollars(more).includes(10)], [true, true, true, false]);
  second({ kalshi: 61, prophetx: 61, novig: 61 });
  await narrow.until("the end of the open one", () => narrow.events.length === 2);
  assert.deepEqual(narrow.events.slice(1).map((e) => [e.event, e.data.venue]), [["signal_end", "novig"]]);
  // the one that heard everything heard the others' too
  await back.until("the others", () => back.events.filter((e) => e.event === "signal_end").length >= 4);
  assert.ok(back.events.some((e) => e.event === "fair") && back.events.some((e) => e.event === "signal" && e.data.venue === "kalshi"));
  // the one that asked for $20 or more is not told the end of what it never heard begin
  const novigEnd = (h: Heard): boolean => h.events.some((e) => e.event === "signal_end" && e.data.venue === "novig" && e.data.side === "away");
  await worth.until("the end", () => novigEnd(worth));
  assert.equal(novigEnd(more), false);
  narrow.close();
  back.close();
  worth.close();
  more.close();
});

test("the stream keeps to its limits: a beat when nothing is said, no more listeners than it takes, and one that does not keep up is dropped", async () => {
  let now = T0;
  const live = new PlayLive({ now: () => now, ...EVERY });
  const stream = new PlayStream(live, { now: () => now, beatMs: 250, maxListeners: 2, maxWaitingBytes: 1024 });
  // a stream given no clock of its own reads the engine at the engine's clock: with two clocks a price the engine
  // holds as fresh is stale to the reader whenever the two differ (as they did here once the real date passed T0)
  assert.equal(new PlayStream(live).state().now, T0);
  const open = (): PassThrough & { status: number; said: string } => {
    const res = new PassThrough({ highWaterMark: 256 }) as PassThrough & { status: number; said: string; writeHead: (status: number) => unknown };
    res.said = "";
    res.writeHead = (status) => ((res.status = status), res);
    stream.serve({ headers: {}, method: "GET" }, res as unknown as ServerResponse, new URL("http://x/api/play/stream"));
    return res;
  };
  const a = open();
  a.on("data", (c: Buffer) => (a.said += c.toString("utf8")));
  const slow = open();
  const third = open();
  third.on("data", (c: Buffer) => (third.said += c.toString("utf8")));
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([a.status, slow.status, third.status, JSON.parse(third.said).error], [200, 200, 503, "2 listeners are connected already, which is the most this service takes."]);
  assert.equal(STREAM_MAX_LISTENERS, 8);

  // nothing happens for a while: a beat says the line is alive, with this machine's time
  now = T0 + 300;
  await new Promise((r) => setTimeout(r, 320));
  assert.match(a.said, new RegExp(`event: beat\\ndata: \\{"now":${T0 + 300}\\}\\n\\n`));

  // a hundred middles: the listener that reads has them all, the one that does not is dropped
  live.games([HEAD], now);
  for (let i = 0; i < 100; i += 1) {
    for (const venue of ["kalshi", "prophetx"] as Venue[]) for (const side of ["away", "home"] as Side[]) live.quote(venue, KEY, side, now + i * 1000, 0, { bid: 3000 + i * 60, bidQty: 100, ask: 3200 + i * 60, askQty: 100 });
    for (const venue of ["kalshi", "prophetx"] as Venue[]) live.read(venue, KEY, now + i * 1000, "p");
  }
  await new Promise((r) => setTimeout(r, 20));
  const health = stream.health() as { listeners: number; opened: number; refused: number; droppedSlow: number };
  assert.deepEqual([health.listeners, health.opened, health.refused, health.droppedSlow], [1, 2, 1, 1]);
  assert.ok((a.said.match(/event: fair/g) ?? []).length >= 98);
  stream.stop();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((stream.health() as { listeners: number }).listeners, 0);
});

test("the settings and the page: the engine is on for the recorder that runs alone unless switched off, a signals key must be a second key of 24 characters, and the page says what was sent and how it graded", async () => {
  const base = { PLAY_RECORDER_KEY: RECORDER_KEY };
  assert.equal(KEEPER_KEY_MIN, 24);
  assert.deepEqual([playKeeperConfig(base).play.live, playKeeperConfig({ ...base, PLAY_RECORDER_LIVE: "off" }).play.live, playKeeperConfig({ ...base, PLAY_RECORDER_LIVE: "0" }).play.live], [{ tradable: ["kalshi", "polymarket_us"], minUsd: 10 }, false, false]);
  assert.deepEqual([playKeeperConfig(base).signalsKey, playKeeperConfig(base).signalsKeyNote], ["", null]);
  assert.deepEqual([playKeeperConfig({ ...base, PLAY_SIGNALS_KEY: SIGNALS_KEY }).signalsKey, playKeeperConfig({ ...base, PLAY_SIGNALS_KEY: SIGNALS_KEY }).signalsKeyNote], [SIGNALS_KEY, null]);
  assert.deepEqual([playKeeperConfig({ ...base, PLAY_SIGNALS_KEY: "short" }).signalsKey, playKeeperConfig({ ...base, PLAY_SIGNALS_KEY: "short" }).signalsKeyNote], ["", "PLAY_SIGNALS_KEY is under 24 characters: it opens nothing"]);
  assert.deepEqual([playKeeperConfig({ ...base, PLAY_SIGNALS_KEY: RECORDER_KEY }).signalsKey, playKeeperConfig({ ...base, PLAY_SIGNALS_KEY: RECORDER_KEY }).signalsKeyNote], ["", "PLAY_SIGNALS_KEY is the same as PLAY_RECORDER_KEY: it is not a second key"]);

  // a recorder with the engine off (the collector's) has no stream, and says so in words
  const dataDir = tmp("off");
  const quiet = new PlayKeeper({ dataDir, play: { sources: [handSource()] }, cryptocomFee: { theta: 0, flatCents: 2 }, cryptocom: { source: null }, now: () => T0, log: () => {}, board: async () => [] });
  assert.deepEqual([quiet.recorder.live, quiet.pages.stream, quiet.health().live], [null, null, "off (PLAY_RECORDER_LIVE)"]);
  const res = new PassThrough() as PassThrough & { status: number; writeHead: (status: number) => unknown };
  res.writeHead = (status) => ((res.status = status), res);
  let said = "";
  res.on("data", (c: Buffer) => (said += c.toString("utf8")));
  assert.equal(quiet.pages.serve(res as unknown as ServerResponse, "/api/play/stream", new URL("http://x/api/play/stream")), true);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual([res.status, JSON.parse(said).error], [404, "Live signals are off on this service (PLAY_RECORDER_LIVE)."]);

  // ---- the page ----
  const dir = tmp("page");
  const { text, events, rec } = recorded(dir);
  const parts = analysePlay(parsePlay(text));
  const summary = summarisePlay([parts]);
  const recent = events.filter((e): e is LiveSignal | LiveGap => e.type === "signal" || e.type === "gap").slice(-4);
  const view: PlayView = { base: "", key: RECORDER_KEY, nav: "", label: "paper only", days: 3, recording: { gamesBeingRead: 0, feeds: {} }, summary, games: [], live: { engine: rec.live!.health(), stream: { listeners: 1, most: 8 }, open: [], recent } };
  const html = renderPlayHtml(view);
  assert.match(html, /<h2>5 · What was sent as it happened<\/h2>/);
  assert.match(html, /<h2>8 · The games<\/h2>/);
  assert.match(html, /Listeners now <b>1<\/b>/);
  assert.match(html, /Sent since the start <b>8 signals<\/b> <small>4 gaps<\/small>/);
  assert.match(html, /<b>8<\/b> signals sent in the games of this window, 8 with a listener connected/);
  assert.match(html, /<h3>Sent as stale \(4\)<\/h3>/);
  assert.match(html, /<b>Stale<\/b>, bought at the soonest delay the record can speak for: 2 still there\. Against the middle as the game began \(1 sent before it\): <span class="ok">\+3¢<\/span> a contract, 100% ahead, too few to read\. Held to the end \(2 in games that are over\): 2 paid, <span class="ok">\+46\.26¢<\/span> a contract, give or take 2\.75¢, \$92\.51\. One game's result is a coin: under some hundreds this says little\./);
  assert.match(html, /<h3>Gaps sent \(4\)<\/h3>/);
  // what it sends for, and what was there to take
  assert.match(html, /<p>Sent only for the venues an order can be placed on: <b>Kalshi and Polymarket US and Novig and ProphetX and Crypto\.com<\/b>\. Every venue read still goes into the middle\. And only from <b>\$0\.00<\/b> under the middle, counting every price on offer that is still under it: 0 held back as smaller than that since the start\.<\/p>/);
  assert.match(html, /When they were sent, \$75\.30 was on offer under the middle in all, \$8\.13 the middle one; 0 were counted down the venue's book and the rest at its best price alone\. That is what was there to take, not what was made: the marks below say that\./);
  // the latest sent, newest first, to the second
  assert.match(html, /<tr><td>8:01:00 PM ET<\/td><td class="lbl">nba:DEN:GSW:2026-12-11<\/td><td>ProphetX <small style="display:inline">poll<\/small><\/td><td>GSW <small style="display:inline">moved<\/small><\/td><td>41¢ <small style="display:inline">500 offered<\/small><\/td><td>41¢<\/td><td>43¢ <small style="display:inline">of 2<\/small><\/td><td><span class="ok">\+2¢<\/span><\/td><td>\$10\.00 <small style="display:inline">500 to 41¢, best price only<\/small><\/td><td>0 ms<\/td><td>1<\/td><\/tr>/);
  assert.match(html, /<td>Novig and ProphetX<\/td><td>both clubs <small style="display:inline">gap<\/small><\/td><td>55¢ and 41¢ <small style="display:inline">500 offered<\/small><\/td><td>97\.49¢<\/td><td>100¢<\/td><td><span class="ok">\+2\.51¢<\/span><\/td><td>\$12\.55 <small style="display:inline">500 of the pair<\/small><\/td>/);
  assert.doesNotMatch(html, /[\u2013\u2014]/);
  // with the engine off the page says so, and with nothing sent that there is nothing to grade
  const offPage = renderPlayHtml({ ...view, live: undefined, summary: summarisePlay([]) });
  assert.match(offPage, /The live engine is off on this service: nothing is being sent from here\./);
  assert.match(offPage, /No game in this window holds anything sent, so there is nothing to grade yet\./);
  assert.doesNotMatch(offPage, /[\u2013\u2014]/);
});
