/**
 * The play scorecard (playCard.ts): the card kept of each finished game, the store that keeps
 * them, and what they add up to.
 *
 * The games are made by hand, so every figure here can be worked out with a pencil: four
 * venues at 49 / 51, and three times over the same thing happens. Kalshi goes up six cents,
 * ProphetX follows 0.6 s later and Novig 2.5 s later. Each time that makes four signals: two
 * stale offers for the away club (ProphetX's and Novig's old 51) and two for the home club
 * that are the venue itself moving (Kalshi and ProphetX coming down). The first is a minute
 * before the start, the second a minute in with the away club 5 up and a basket shown five
 * seconds later, the third at 200 s with nothing shown after it.
 *
 * Nothing here opens a socket to a venue: the bucket is a stand-in in memory.
 */

import assert from "node:assert/strict";
import test, { after } from "node:test";
import type { ServerResponse } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { gzipSync } from "node:zlib";
import { ARCHIVE_MANIFEST, PlayArchive } from "../src/sportsVenues/playArchive";
import {
  CARD_ADVICE_FILLS,
  CARD_FEW_FILLS,
  CARD_FEW_NIGHTS,
  CARD_SCORE_SOON_MS,
  PLAY_CARD_CAPS,
  PLAY_CARD_PATHS,
  PLAY_CARD_VERSION,
  PlayCards,
  cardDate,
  cardFrom,
  cardOf,
  cardText,
  cardsDirOf,
  countSignal as countOne,
  listCardFiles,
  marginALot,
  playFileLineBytes,
  summariseCards,
  type CardSignal,
  type CardsBuilt,
  type PlayCard,
  type PlayScorecard,
} from "../src/sportsVenues/playCard";
import { renderPlayCardHtml } from "../src/sportsVenues/playCardHtml";
import { playWhole, summariseFair } from "../src/sportsVenues/playFair";
import { KEEPER_MAINTAIN_EVERY_MS, PlayKeeper, playKeeperRoute, type ReplayReader } from "../src/sportsVenues/playKeeper";
import { PLAY_TRADABLE } from "../src/sportsVenues/playLive";
import { PLAY_CLOSED_AFTER_MS, listPlayFiles, parsePlay } from "../src/sportsVenues/playRecord";
import { PLAY_LEAD_MS } from "../src/sportsVenues/playRecorder";
import { summariseRef } from "../src/sportsVenues/playRef";
import { PLAY_RULES, analysePlay, summarisePlay, type PlayFill } from "../src/sportsVenues/playReplay";
import { PLAY_PATHS } from "../src/sportsVenues/playService";
import type { PlaySink, PlaySource } from "../src/sportsVenues/playSources";
import { PlayThread } from "../src/sportsVenues/playThread";
import { PLAY_WORK_PATHS, PlayWork } from "../src/sportsVenues/playWork";
import type { Game, SideQuote, Venue, VenueListing } from "../src/sportsVenues/types";

const T0 = Date.parse("2026-11-10T00:30:00Z");
const KEY = "nba:CLE:CHA:2026-11-09";
const NAME = "nba_CLE_CHA_2026-11-09";
const S = 1000;
const tmp = (name: string): string => mkdtempSync(join(tmpdir(), `sv-card-${name}-`));
const at = (sec: number): number => T0 + sec * S;

/**
 * A game's file, by hand (the header of this file). `untilSec`: where the record ends, 400 s
 * after the start unless said. `final: false`: the scoreboard never says FINAL. `sent`: the
 * live engine sent Novig's stale offer both times, and one gap. `fromPlay`: the record
 * begins 40 s into the game, so the scoreboard's first line already has it under way.
 */
function cardGame(more: { key?: string; final?: boolean; untilSec?: number; sent?: boolean; fromPlay?: boolean; books?: boolean } = {}): string {
  const key = more.key ?? KEY;
  const QTY = 50_000;
  const [league, away, home] = key.split(":");
  const lines: unknown[] = [{ k: "g", v: 1, key, league, awayCode: away, homeCode: home, awayName: "Cleveland Cavaliers", homeName: "Charlotte Hornets", startMs: T0, venues: { kalshi: { id: "k", fee: { theta: 0.07 } }, novig: { id: "n", fee: { theta: 0.06 } }, prophetx: { id: "x", fee: { theta: 0 } }, polymarket_us: { id: "p", fee: { theta: 0.095 } } } }];
  const until = more.untilSec ?? 400;
  const both = (v: string, sec: number, bid: number, ask: number, qty = QTY): void => {
    if (sec > until) return;
    lines.push(["q", v, "a", at(sec), 0, bid * 100, qty, ask * 100, qty]);
    lines.push(["q", v, "h", at(sec), 0, (100 - ask) * 100, qty, (100 - bid) * 100, qty]);
  };
  const from = more.fromPlay ? 40 : -120;
  for (const v of ["k", "n", "x", "p"]) both(v, from, 49, 51);
  let bid = 49;
  // a book's two prices, each a cent over the club's chance: a 2 cent margin, and half of it off each is the chance
  const book = (name: string, sec: number, chance: number, read = false): void => {
    if (!more.books || sec > until) return;
    lines.push(["r", name, "a", at(sec), at(sec) - 80, chance ? (chance + 1) * 100 : 0, ...(read ? [1] : [])]);
    lines.push(["r", name, "h", at(sec), at(sec) - 80, chance ? (101 - chance) * 100 : 0, ...(read ? [1] : [])]);
  };
  if (more.books) lines.push({ k: "r", ms: at(from), fixture: "fx-1", away: "Cleveland Cavaliers", home: "Charlotte Hornets", startMs: T0 });
  book("pinnacle", from, 50);
  book("draftkings", from, 50);
  const jump = (sec: number): void => {
    bid += 6;
    // Pinnacle takes the game off its board 3 s before Kalshi moves, and is back at the new price 2 s before; DraftKings follows 6 s after
    book("pinnacle", sec - 3, 0);
    book("pinnacle", sec - 2, bid + 1);
    both("k", sec, bid, bid + 2);
    both("x", sec + 0.6, bid, bid + 2);
    both("n", sec + 2.5, bid, bid + 2);
    book("draftkings", sec + 6, bid + 1);
  };
  if (!more.fromPlay) jump(-60);
  jump(60);
  jump(200);
  // a size alone changes near the end, so the record runs past every mark
  both("k", until - 10, bid, bid + 2, 40_000);
  for (let sec = from + 10; sec <= until; sec += 10) {
    lines.push(["k", "k", at(sec), 10, 1000, 0, "s"]);
    lines.push(["k", "n", at(sec), 10, 1000, 40, "p"]);
    lines.push(["k", "x", at(sec), 10, 1000, 35, "p"]);
    if (more.books) lines.push(["rk", at(sec), 4, 5000]);
  }
  for (let sec = from + 30; sec <= until; sec += 30) lines.push(["k", "p", at(sec), 1, 30_000, 30, "p"]);
  const score = (sec: number, a: number, h: number, period: number, status: string, note = ""): void => {
    if (sec <= until && sec >= from - 10) lines.push(["s", at(sec), a, h, period, "", status, note, ""]);
  };
  score(-110, 0, 0, 0, "SCHEDULED");
  score(0, 0, 0, 1, "IN_PROGRESS");
  score(30, 5, 0, 1, "IN_PROGRESS", "Mitchell makes three point jumper");
  score(65, 7, 0, 1, "IN_PROGRESS", "Mitchell makes driving layup");
  if (more.final !== false) score(until - 5, 7, 0, 4, "FINAL");
  if (more.sent) {
    // Novig's 51 with its fee (6% x .51 x .49 = 1.50) against a middle of 56, a minute before the start
    lines.push({ k: "x", t: "s", id: "b-1", ms: at(-59.4), v: "n", s: "a", ask: 5100, qty: 50_000, cost: 5250, fair: 5600, edge: 350, kind: "stale", gap: 1000, age: 500, n: 2, by: "x", to: 1, tq: 50_000, tto: 5100, tavg: 5250, tusd: 17_500_000, tn: 1, tbk: 0 });
    lines.push({ k: "x", t: "se", id: "b-1", ms: at(-57.5) });
    // and its 57 (fee 6% x .57 x .43 = 1.48) against 62, a minute in
    lines.push({ k: "x", t: "s", id: "b-2", ms: at(60.6), v: "n", s: "a", ask: 5700, qty: 50_000, cost: 5848, fair: 6200, edge: 352, kind: "stale", gap: 1000, age: 500, n: 2, by: "x", to: 0, tq: 50_000, tto: 5700, tavg: 5848, tusd: 17_600_000, tn: 1, tbk: 1 });
    lines.push({ k: "x", t: "se", id: "b-2", ms: at(62.5) });
    lines.push({ k: "x", t: "g", id: "b-3", ms: at(60.6), a: "n", h: "x", edge: 252, qty: 50_000, gap: 1000, to: 1 });
    lines.push({ k: "x", t: "ge", id: "b-3", ms: at(62.5) });
  }
  return `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
}

const cardOfText = (text: string): PlayCard => {
  const game = parsePlay(text);
  assert.equal(game.unread, 0);
  return cardOf(game, analysePlay(game));
};
const found = (card: PlayCard, sec: number, venue: Venue, side: "away" | "home"): CardSignal => {
  const row = card.signals.find((s) => s.origin === "found" && s.ms === at(sec) && s.venue === venue && s.side === side);
  assert.ok(row, `no signal found at ${sec}s on ${venue} ${side}`);
  return row;
};
const stateOf = (s: CardSignal): unknown[] => [s.inPlay, s.period, s.margin, s.sinceScoreMs, s.scoreSoon];

// ---------------------------------------------------------------------------
// the card
// ---------------------------------------------------------------------------

test("a card: the game, the rules, every signal of both origins with its marks, the gaps that stood and the jumps; it goes through JSON and through its own file unchanged", () => {
  const game = parsePlay(cardGame({ sent: true }));
  const parts = analysePlay(game);
  const card = cardOf(game, parts);

  // ---- the game ----
  assert.deepEqual(
    [card.v, card.key, card.league, card.date, card.game, card.away, card.home, card.startMs, card.fromMs, card.toMs, card.begunMs, card.begunBefore, card.winner, card.final, card.score],
    [PLAY_CARD_VERSION, KEY, "nba", "2026-11-09", "Cleveland Cavaliers at Charlotte Hornets", "CLE", "CHA", T0, at(-120), at(390), T0, false, "away", true, { away: 7, home: 0, period: 4, status: "FINAL" }],
  );
  assert.deepEqual(card.rules, PLAY_RULES);
  // the venues an order can be placed on are the live engine's, unless others are handed in
  assert.deepEqual([card.tradable, PLAY_TRADABLE], [["kalshi", "polymarket_us"], ["kalshi", "polymarket_us"]]);
  assert.deepEqual(cardOf(game, parts, PLAY_RULES, { tradable: ["novig"] }).signals.filter((s) => s.tradable).map((s) => s.venue), ["novig", "novig", "novig", "novig", "novig"]);
  assert.deepEqual(
    card.coverage.map((c) => [c.venue, c.how, c.readGapMs, c.usedShare, Boolean(c.leftOut)]),
    [["kalshi", "stream", 0, 1, false], ["polymarket_us", "poll", 30_000, 0, true], ["novig", "poll", 1000, 1, false], ["prophetx", "poll", 1000, 1, false], ["cryptocom", "none", 0, 0, true]],
  );
  // what the lists were cut from: of nine gaps found, the six that stood are kept
  assert.deepEqual(card.counts, { sent: 2, found: 12, gapsSent: 1, gapsFound: 9, gapsStood: 6, jumps: 3, scoreChanges: 2 });
  assert.deepEqual([card.signals.length, card.gaps.length, card.jumps.length], [14, 7, 3]);

  // ---- a signal's row: hundredths of a cent, hundredths of a contract, micro-dollars ----
  // Novig's 51 for the away club with its fee is 52.50, the middle of the others 56: 3.50 under,
  // on 500 contracts, $17.50 on offer. Still there at once, a quarter second and a second late.
  const novig = found(card, -59.4, "novig", "away");
  const there: PlayFill = { cost: 5250, qty: 50_000, toFair: [350, 350, 350], toExit: [-500, 101, 101] };
  assert.deepEqual(novig, {
    origin: "found",
    id: null,
    ms: at(-59.4),
    venue: "novig",
    side: "away",
    kind: "stale",
    tradable: false,
    ask: 5100,
    cost: 5250,
    fair: 5600,
    edge: 350,
    usd: 17_500_000,
    book: false,
    heardBy: null,
    lifeMs: 1900,
    gapMs: 1000,
    fills: [there, there, { ...there, toExit: [101, 101, 101] }, "gone", "gone"],
    held: null,
    inPlay: false,
    period: 0,
    margin: 0,
    sinceScoreMs: null,
    scoreSoon: false,
  });
  // the same offer as the live engine sent it: its id, who heard it, what the message said was
  // there to take, and what holding it was worth at the close (56 less 52.50) and at the
  // result (the away club won: a dollar less 52.50)
  const sent = card.signals.filter((s) => s.origin === "sent");
  assert.deepEqual(
    sent.map((s) => [s.id, s.ms, s.venue, s.side, s.kind, s.usd, s.book, s.heardBy, s.inPlay, s.held]),
    [
      ["b-1", at(-59.4), "novig", "away", "stale", 17_500_000, false, 1, false, { delayMs: 0, cost: 5250, qty: 50_000, close: 350, result: 4750 }],
      // sent after the start: there is no close to hold it to
      ["b-2", at(60.6), "novig", "away", "stale", 17_600_000, true, 0, true, { delayMs: 0, cost: 5848, qty: 50_000, close: null, result: 4152 }],
    ],
  );
  assert.deepEqual(sent[0].fills, novig.fills);
  // Kalshi is a venue an order can be placed on; the other three that made signals are not
  assert.deepEqual([...new Set(card.signals.filter((s) => s.tradable).map((s) => s.venue))], ["kalshi"]);

  // ---- the gaps: the one sent, and of those found only the ones read again and still there ----
  assert.deepEqual(
    card.gaps.map((g) => [g.origin, g.id, (g.ms - T0) / S, g.away, g.home, g.edge, g.stood, g.tradable]),
    [
      ["sent", "b-3", 60.6, "novig", "prophetx", 252, true, false],
      ["found", null, -60, "novig", "kalshi", 76, true, false],
      ["found", null, -59.4, "novig", "prophetx", 250, true, false],
      ["found", null, 60, "novig", "kalshi", 85, true, false],
      ["found", null, 60.6, "novig", "prophetx", 252, true, false],
      ["found", null, 200, "novig", "kalshi", 105, true, false],
      ["found", null, 200.6, "novig", "prophetx", 260, true, false],
    ],
  );
  assert.equal(card.gaps[1].after.length, PLAY_RULES.delaysMs.length);

  // ---- the jumps, as the replay made them, less the key the card already has ----
  assert.deepEqual(card.jumps, parts.jumps.map(({ key: _key, sinceMs: _since, ...j }) => j));
  assert.deepEqual(card.jumps[1].order, [
    { venue: "kalshi", ms: at(60), readGapMs: 0 },
    { venue: "prophetx", ms: at(60.6), readGapMs: 1000 },
    { venue: "novig", ms: at(62.5), readGapMs: 1000 },
  ]);

  // ---- through JSON, and through its file ----
  assert.deepEqual(JSON.parse(JSON.stringify(card)), card);
  const text = cardText(card);
  assert.deepEqual(cardFrom(text), card);
  // the file is one JSON object, a row a line
  const whole = JSON.parse(text) as { v: number; key: string; signals: unknown[][] };
  assert.deepEqual([whole.v, whole.key, whole.signals.length, text.split("\n").length > 20], [1, KEY, 14, true]);
  // half the size of naming every field in every row, or less
  assert.ok(text.length < JSON.stringify(card).length * 0.6, `${text.length} against ${JSON.stringify(card).length}`);

  // ---- what is not a card of this version is no card ----
  assert.equal(cardFrom("not a card"), null);
  assert.equal(cardFrom("{}"), null);
  assert.equal(cardFrom(text.replace('"v":1', '"v":2')), null);
  assert.equal(cardFrom(text.slice(0, text.length - 40)), null);
  // a row cut short
  assert.equal(cardFrom(text.replace(/,\[\[5250,50000,[^\n]*\n/, "],\n")), null);
});

test("the state of the game at each signal: before the start or in play, the period, the margin as the signal's own club sees it, how long since a score, and whether one was shown within 30 seconds after", () => {
  const card = cardOfText(cardGame());

  // a minute before the start: the scoreboard had it as scheduled, nothing scored, and the first basket is 90 s off
  for (const s of card.signals.filter((x) => x.ms < T0)) assert.deepEqual(stateOf(s), [false, 0, 0, null, false]);
  assert.equal(card.signals.filter((x) => x.ms < T0).length, 4);

  // a minute in: Cleveland, away, leads 5-0 since 30 s. The home club's signal is 5 behind, the
  // away club's 5 ahead. The scoreboard shows the next basket at 65 s: five seconds after it.
  assert.equal(CARD_SCORE_SOON_MS, 30_000);
  assert.deepEqual(stateOf(found(card, 60, "kalshi", "home")), [true, 1, -5, 30_000, true]);
  assert.deepEqual(stateOf(found(card, 60, "prophetx", "away")), [true, 1, 5, 30_000, true]);
  assert.deepEqual(stateOf(found(card, 60.6, "novig", "away")), [true, 1, 5, 30_600, true]);
  assert.deepEqual(stateOf(found(card, 60.6, "prophetx", "home")), [true, 1, -5, 30_600, true]);

  // at 200 s: 7-0 since 65 s, and nothing shown in the half minute after
  assert.deepEqual(stateOf(found(card, 200, "kalshi", "home")), [true, 1, -7, 135_000, false]);
  assert.deepEqual(stateOf(found(card, 200.6, "novig", "away")), [true, 1, 7, 135_600, false]);

  // the fair price is the middle the offer was under: the home club at 44 a minute in, the away club at 62
  assert.deepEqual([found(card, 60, "kalshi", "home").fair, found(card, 60.6, "novig", "away").fair], [4400, 6200]);

  // ---- a record that ends 15 s after a signal cannot say whether a score followed: not known, and a mark past the end is none ----
  const cut = cardOfText(cardGame({ untilSec: 215, final: false }));
  assert.deepEqual([cut.final, cut.winner, cut.toMs], [false, null, at(205)]);
  assert.deepEqual(stateOf(found(cut, 200, "kalshi", "home")), [true, 1, -7, 135_000, null]);
  assert.deepEqual((found(cut, 200.6, "novig", "away").fills[0] as PlayFill).toFair, [360, null, null]);
  assert.deepEqual(cardFrom(cardText(cut)), cut);

  // ---- a record that begins 40 s into the game: the scoreboard's first line already has it under way ----
  const late = cardOfText(cardGame({ fromPlay: true }));
  assert.deepEqual([late.begunBefore, late.begunMs, late.fromMs], [true, at(30), at(40)]);
  // in play, 5 behind; the record holds no change of score before it, so how long since one is not known
  assert.deepEqual(stateOf(found(late, 60, "kalshi", "home")), [true, 1, -5, null, true]);

  // ---- no scoreboard line at all: told apart by the scheduled start, and the card says so ----
  const noBoard = cardOfText(cardGame().split("\n").filter((l) => !l.startsWith('["s"')).join("\n"));
  assert.deepEqual(stateOf(found(noBoard, -60, "kalshi", "home")), [false, null, null, null, false]);
  assert.deepEqual(stateOf(found(noBoard, 60, "kalshi", "home")), [true, null, null, null, false]);
  assert.deepEqual(noBoard.notes, ["The scoreboard has no line in this record: before the start and in play are told apart by the scheduled start."]);
});

// ---------------------------------------------------------------------------
// the sum
// ---------------------------------------------------------------------------

const BASE = cardOfText(cardGame());
/** A card by hand: the game of the header with these signals in place of its own. */
const handCard = (date: string, signals: CardSignal[], more: Partial<PlayCard> = {}): PlayCard => ({ ...BASE, key: `nba:AAA:BBB:${date}:${Math.random().toString(36).slice(2, 8)}`, date, signals, gaps: [], jumps: [], counts: { ...BASE.counts, found: signals.filter((s) => s.origin === "found").length, sent: signals.filter((s) => s.origin === "sent").length, gapsStood: 0, gapsSent: 0, jumps: 0 }, ...more });
/** A fill at 50 cents on `qty` hundredths of a contract, worth `mark` hundredths of a cent against the middle at every horizon and 2 cents less to leave. */
const fill = (mark: number, qty = 10_000): PlayFill => ({ cost: 5000, qty, toFair: [mark, mark, mark], toExit: [mark - 200, mark - 200, mark - 200] });
/**
 * A signal by hand: a stale offer on Kalshi for the home club, in play in the second period,
 * 3 ahead. `mark`: what it was worth at every delay, or "gone" or "unknown" at every delay.
 */
const sig = (mark: number | "gone" | "unknown", more: Partial<CardSignal> = {}): CardSignal => ({
  origin: "found",
  id: null,
  ms: at(100),
  venue: "kalshi",
  side: "home",
  kind: "stale",
  tradable: true,
  ask: 5000,
  cost: 5000,
  fair: 5200,
  edge: 200,
  usd: 10_000_000,
  book: false,
  heardBy: null,
  lifeMs: 2000,
  gapMs: 0,
  fills: PLAY_RULES.delaysMs.map(() => (typeof mark === "number" ? fill(mark) : mark)),
  held: null,
  inPlay: true,
  period: 2,
  margin: 3,
  sinceScoreMs: 60_000,
  scoreSoon: false,
  ...more,
});
const rowsOf = (rows: Array<{ key: string; signals: number; filled: number }>): Array<[string, number, number]> => rows.map((r) => [r.key, r.signals, r.filled]);

test("one way of counting: the soonest delay the record can speak for, the mark at the second horizon, dollars on 100 contracts or on what the offer held", () => {
  const card = handCard("2026-11-09", []);
  const countSignal = (c: PlayCard, row: CardSignal): Omit<ReturnType<typeof countOne>, "row"> => {
    const { row: _row, ...counted } = countOne(c, row);
    return counted;
  };
  // filled at once
  assert.deepEqual(countSignal(card, sig(150)), { known: true, filled: true, mark: 150, exit: -50, qty: 10_000, close: null, result: -5000 });
  // not known at once or a quarter second late (the venue had not been read again): counted at a second late
  const lateRead = sig(0, { fills: ["unknown", "unknown", fill(100), fill(500), fill(500)] });
  assert.deepEqual(countSignal(card, lateRead), { known: true, filled: true, mark: 100, exit: -100, qty: 10_000, close: null, result: -5000 });
  // the first delay it is known at, the offer had gone: known, and not filled, whatever came later
  assert.deepEqual(countSignal(card, sig(0, { fills: ["unknown", "gone", fill(100), fill(100), fill(100)] })), { known: true, filled: false, mark: null, exit: null, qty: 0, close: null, result: null });
  // never known
  assert.deepEqual(countSignal(card, sig("unknown")), { known: false, filled: false, mark: null, exit: null, qty: 0, close: null, result: null });
  // the mark is the second horizon's (10 s) and leaving is the last one's (60 s); the offer held 40 contracts, under the 100 a trade is counted at
  const marked = sig(0, { fills: PLAY_RULES.delaysMs.map(() => ({ cost: 5000, qty: 4000, toFair: [10, 20, 30], toExit: [-10, -20, -30] })) });
  assert.deepEqual([PLAY_RULES.horizonsMs, PLAY_RULES.size], [[1000, 10_000, 60_000], 100]);
  assert.deepEqual(countSignal(card, marked), { known: true, filled: true, mark: 20, exit: -30, qty: 4000, close: null, result: -5000 });
  // a mark past the end of the record is none: filled, and not marked
  const unmarked = sig(0, { fills: PLAY_RULES.delaysMs.map(() => ({ cost: 5000, qty: 10_000, toFair: [10, null, null], toExit: [-10, null, null] })) });
  assert.deepEqual(countSignal(card, unmarked), { known: true, filled: true, mark: null, exit: null, qty: 10_000, close: null, result: -5000 });
  // the away club won: a contract on it paid a dollar, one on the home club nothing; with no winner there is no result
  assert.equal(countSignal(card, sig(150, { side: "away" })).result, 5000);
  assert.equal(countSignal({ ...card, winner: null }, sig(150)).result, null);
  // what was sent and held to the close
  assert.equal(countSignal(card, sig(150, { origin: "sent", id: "b-9", held: { delayMs: 0, cost: 5000, qty: 10_000, close: 80, result: -5000 } })).close, 80);

  // ---- and in a cell: the dollars of the 40-contract fill are 0.2 cents on 40 contracts ----
  const sum = summariseCards([handCard("2026-11-09", [marked, unmarked, lateRead])]);
  const cell = sum.found.all.total;
  assert.deepEqual([cell.signals, cell.known, cell.filled, cell.marked, cell.meanCents, cell.usd], [3, 3, 3, 2, 0.6, 1.08]);
  assert.match(sum.counting, /^Each signal is counted once: bought at the soonest delay its venue's reads can speak for \(of at once, 250 ms late, 1 s late, 2 s late, 5 s late\), and only if the offer was still there at the price seen\. Its mark is the middle of every venue 10 seconds after the fill, less what was paid with the fee, a contract\. Dollars are that mark on 100 contracts, or on what the offer held when that was less\. Beside it: what leaving on the venue's own bid less its fee would have fetched 60 seconds after\.$/);
});

test("a cell: three fills marked +1, +2 and +3 cents have a mean of 2, a deviation of 1 and an error of 0.58; an offer that had gone is known and not filled, and under 30 fills the cell says too few to read", () => {
  const sum = summariseCards([handCard("2026-11-09", [sig(100), sig(200), sig(300), sig("gone"), sig("unknown")])]);
  assert.deepEqual(sum.found.all.total, {
    signals: 5,
    // the one whose venue was never read again is not known
    known: 4,
    filled: 3,
    filledShare: 0.75,
    marked: 3,
    meanCents: 2,
    // the deviation of 1, 2, 3 about 2: root of (1 + 0 + 1) / 2
    sdCents: 1,
    // over the root of three
    seCents: 0.58,
    meanOverSe: 3.46,
    aheadShare: 1,
    // 1 + 2 + 3 cents on 100 contracts each
    usd: 6,
    // to leave: 2 cents less each, so -1, 0, +1
    exit: { count: 3, meanCents: 0, seCents: 0.58 },
    // the home club lost: each contract bought at 50 paid nothing
    result: { count: 3, meanCents: -50, seCents: 0, usd: -150 },
    sample: "too few to read",
  });
  assert.equal(CARD_FEW_FILLS, 30);
  // what was found has no close: only what was sent was held to one
  assert.equal("close" in sum.found.all.total, false);
  assert.equal("close" in sum.sent.all.total, true);
  // thirty fills are enough to read
  const thirty = summariseCards([handCard("2026-11-09", Array.from({ length: 30 }, (_, i) => sig(i % 2 ? 100 : 300)))]);
  assert.deepEqual([thirty.found.all.total.marked, thirty.found.all.total.sample, thirty.found.all.total.aheadShare], [30, "enough to read", 1]);
  // one fill has a mean and no deviation
  const one = summariseCards([handCard("2026-11-09", [sig(-100)])]).found.all.total;
  assert.deepEqual([one.meanCents, one.sdCents, one.seCents, one.meanOverSe, one.aheadShare, one.usd], [-1, null, null, null, 0, -1]);
});

test("the splits: what was sent and what the replay finds are apart, as are the venues an order can be placed on and every venue; each signal lands in the row its game and its own figures put it in", () => {
  const card = cardOfText(cardGame({ sent: true }));
  const sum = summariseCards([card]);
  assert.deepEqual([sum.games, sum.nights, sum.from, sum.to, sum.leagues, sum.signals, sum.gaps, sum.tradable, sum.otherRules], [1, 1, "2026-11-09", "2026-11-09", [{ league: "nba", games: 1 }], { sent: 2, found: 12 }, { sent: 1, foundThatStood: 6 }, ["kalshi", "polymarket_us"], 0]);
  assert.deepEqual(sum.rules, PLAY_RULES);

  // ---- the four counts ----
  // found, every venue: twelve. Three of ProphetX's stale offers lived 0.6 s and were gone when it was next read.
  assert.deepEqual([sum.found.all.total.signals, sum.found.all.total.known, sum.found.all.total.filled], [12, 12, 9]);
  // found, where an order can be placed: Kalshi's three, each the venue itself coming down, each a loss of the fee and more
  assert.deepEqual([sum.found.tradable.total.signals, sum.found.tradable.total.filled, sum.found.tradable.total.meanCents, sum.found.tradable.total.usd], [3, 3, -2.65, -7.96]);
  // sent: Novig's two. Novig is not a venue an order can be placed on.
  assert.deepEqual([sum.sent.all.total.signals, sum.sent.all.total.filled, sum.sent.all.total.meanCents, sum.sent.all.total.usd], [2, 2, 3.51, 7.02]);
  assert.deepEqual([sum.sent.tradable.total.signals, sum.sent.tradable.total.meanCents], [0, null]);
  // held: the one sent before the start to the close (56 less 52.50), both to the result (the away club won)
  assert.deepEqual(sum.sent.all.total.close, { count: 1, meanCents: 3.5, seCents: null });
  assert.deepEqual(sum.sent.all.total.result, { count: 2, meanCents: 44.51, seCents: 2.99, usd: 89.02 });

  // ---- before the start or in play ----
  const f = sum.found.all.splits;
  assert.deepEqual(rowsOf(f.phase), [["before", 4, 3], ["play", 8, 6]]);
  assert.deepEqual(rowsOf(sum.sent.all.splits.phase), [["before", 1, 1], ["play", 1, 1]]);
  // a signal before the start has no period, margin or score to come: it is in a row of its own in each
  assert.deepEqual(rowsOf(f.period), [["before", 4, 3], ["p1", 8, 6]]);

  // ---- the margin, as the signal's own club sees it ----
  // the home club trails 5-0 and then 7-0: its four signals are behind. Ten is a lot in the NBA.
  assert.equal(marginALot("nba"), 10);
  assert.deepEqual(rowsOf(f.margin), [["before", 4, 3], ["behindLittle", 4, 4], ["aheadLittle", 4, 2]]);
  assert.deepEqual(f.margin.map((r) => r.label), ["before the start", "behind by a little", "ahead by a little"]);
  // the four behind are the venue itself coming down: -2.67, -1.00, -2.55, -1.00
  assert.deepEqual([f.margin[1].meanCents, f.margin[1].usd], [-1.8, -7.22]);
  assert.match(sum.marginCuts, /^The margin is the signal's own club's score less the other's, as the scoreboard showed it then\. Level is no margin\. A lot is 10 or more in the NBA, 9 or more in the NFL, 2 or more in the NHL, 3 or more in the MLB, and 2 or more in any other league\. A little is anything less\.$/);

  // ---- just ahead of a score being shown, or not ----
  assert.deepEqual(rowsOf(f.scoreSoon), [["before", 4, 3], ["ahead", 4, 3], ["not", 4, 3]]);
  assert.deepEqual(f.scoreSoon.map((r) => r.label), ["before the start", "a score was shown within 30 seconds after", "no score was shown within 30 seconds after"]);

  // ---- the rest ----
  assert.deepEqual(rowsOf(f.league), [["nba", 12, 9]]);
  assert.deepEqual(rowsOf(f.kind), [["stale", 6, 3], ["moved", 6, 6]]);
  assert.deepEqual(f.venue.map((r) => [r.key, r.label, r.signals, r.filled]), [["kalshi", "Kalshi", 3, 3], ["novig", "Novig", 3, 3], ["prophetx", "ProphetX", 6, 3]]);
  // the edges are 2.00 (ProphetX's six) and 3.26 to 3.60 (Kalshi's and Novig's)
  assert.deepEqual(f.edge.map((r) => [r.key, r.label, r.signals]), [["from2", "2 to 3 cents", 6], ["from3", "3 to 5 cents", 6]]);
  // the price: 35 and 38 for the home club late on; 41 to 59; 62, 65 and 68 for the away club
  assert.deepEqual(f.fair.map((r) => [r.key, r.label, r.signals]), [["from20", "20 to 40 cents", 2], ["from40", "40 to 60 cents", 7], ["from60", "60 to 80 cents", 3]]);
  assert.deepEqual(f.kindByEdge.map((r) => [r.key, r.signals]), [["stale|from2", 3], ["stale|from3", 3], ["moved|from2", 3], ["moved|from3", 3]]);
  // every split is the same twelve signals
  for (const rows of Object.values(f)) assert.equal(rows.reduce((n, r) => n + r.signals, 0), 12);

  // ---- every bucket of an edge, a price and a margin, by hand ----
  const edges = summariseCards([handCard("2026-11-09", [99, 100, 149, 150, 200, 299, 300, 499, 500, 2000].map((edge) => sig(100, { edge })))]).found.all.splits.edge;
  assert.deepEqual(edges.map((r) => [r.label, r.signals]), [["under 1 cent", 1], ["1 to 1.5 cents", 2], ["1.5 to 2 cents", 1], ["2 to 3 cents", 2], ["3 to 5 cents", 2], ["5 cents and over", 2]]);
  const fairs = summariseCards([handCard("2026-11-09", [800, 1999, 2000, 3999, 4000, 6000, 7999, 8000, 9200].map((fair) => sig(100, { fair })))]).found.all.splits.fair;
  assert.deepEqual(fairs.map((r) => [r.label, r.signals]), [["under 20 cents", 2], ["20 to 40 cents", 2], ["40 to 60 cents", 1], ["60 to 80 cents", 2], ["80 cents and over", 2]]);
  const margins = (league: string, list: Array<number | null>): Array<[string, number]> => summariseCards([handCard("2026-11-09", list.map((margin) => sig(100, { margin })), { league })]).found.all.splits.margin.map((r) => [r.key, r.signals]);
  assert.deepEqual(margins("nba", [-12, -10, -9, -1, 0, 1, 9, 10, 30, null]), [["behindLot", 2], ["behindLittle", 2], ["level", 1], ["aheadLittle", 2], ["aheadLot", 2], ["unknown", 1]]);
  // one goal is a little in the NHL and two are a lot
  assert.deepEqual(margins("nhl", [-2, -1, 0, 1, 2]), [["behindLot", 1], ["behindLittle", 1], ["level", 1], ["aheadLittle", 1], ["aheadLot", 1]]);
  const soon = summariseCards([handCard("2026-11-09", [sig(100, { scoreSoon: true }), sig(100, { scoreSoon: null }), sig(100, { scoreSoon: false, inPlay: false })])]).found.all.splits.scoreSoon;
  assert.deepEqual(soon.map((r) => [r.key, r.label]), [["before", "before the start"], ["ahead", "a score was shown within 30 seconds after"], ["unknown", "not known: the record ended first"]]);

  // ---- one league alone ----
  const two = [card, handCard("2026-11-09", [sig(100)], { league: "nhl" })];
  assert.deepEqual([summariseCards(two).games, summariseCards(two, { league: "NHL" }).games, summariseCards(two, { league: "nhl" }).found.all.total.signals, summariseCards(two).leagues], [2, 1, 1, [{ league: "nba", games: 1 }, { league: "nhl", games: 1 }]]);
});

test("by night: a row for each Eastern date, the rows add up to the whole, and the mean night is set against the deviation of a night; under 20 nights it says too few", () => {
  const cards = [
    handCard("2026-11-09", [sig(300), sig(300)]),
    handCard("2026-11-10", [sig(200)]),
    // a second game the same night, with no signal
    handCard("2026-11-10", []),
    // no winner known: its night has no result
    handCard("2026-11-11", [sig(-200), sig("unknown")], { winner: null }),
    // a night whose only offer had gone: a night of nothing, and it counts
    handCard("2026-11-12", [sig("gone")]),
  ];
  const sum = summariseCards(cards);
  const n = sum.found.all.nights;
  assert.deepEqual(n.rows, [
    { date: "2026-11-09", games: 1, signals: 2, fills: 2, usd: 6, resultUsd: -100 },
    { date: "2026-11-10", games: 2, signals: 1, fills: 1, usd: 2, resultUsd: -50 },
    { date: "2026-11-11", games: 1, signals: 2, fills: 1, usd: -2, resultUsd: null },
    { date: "2026-11-12", games: 1, signals: 1, fills: 0, usd: 0, resultUsd: 0 },
  ]);
  // the nights add up to the whole
  const total = sum.found.all.total;
  assert.deepEqual(
    [n.rows.reduce((x, r) => x + r.games, 0), n.rows.reduce((x, r) => x + r.signals, 0), n.rows.reduce((x, r) => x + r.fills, 0), n.rows.reduce((x, r) => x + r.usd, 0), n.rows.reduce((x, r) => x + (r.resultUsd ?? 0), 0)],
    [sum.games, total.signals, total.filled, total.usd, total.result.usd],
  );
  assert.deepEqual([sum.games, sum.nights, total.usd], [5, 4, 6]);
  // 6, 2, -2, 0: a mean of 1.50; about it 4.5, 0.5, -3.5, -1.5, so a deviation of root (35 / 3) = 3.42; 1.5 / 3.4157 = 0.44
  assert.deepEqual([n.count, n.meanNightUsd, n.sdOfANightUsd, n.meanNightOverSdOfANight, n.sample], [4, 1.5, 3.42, 0.44, "too few to read"]);
  // at the result, the three nights that have one: -100, -50, 0
  assert.deepEqual(n.atResult, { nights: 3, meanNightUsd: -50, sdOfANightUsd: 50, meanNightOverSdOfANight: -1 });
  assert.equal(CARD_FEW_NIGHTS, 20);
  // twenty nights are enough
  const twenty = summariseCards(Array.from({ length: 20 }, (_, i) => handCard(`2026-11-${String(i + 1).padStart(2, "0")}`, [sig(i % 2 ? 100 : 300)])));
  assert.deepEqual([twenty.found.all.nights.count, twenty.found.all.nights.sample, twenty.found.all.nights.meanNightUsd], [20, "enough to read", 2]);
  // nothing at all
  const none = summariseCards([]);
  assert.deepEqual([none.games, none.nights, none.from, none.rules, none.found.all.nights.rows, none.found.all.nights.meanNightUsd, none.found.all.total.signals], [0, 0, null, null, [], null, 0]);

  // a card says its own Eastern date: a game at 9 in the evening Eastern is the next day in UTC
  assert.deepEqual([cardDate(Date.parse("2026-11-10T02:00:00Z")), cardDate(Date.parse("2026-11-10T06:00:00Z"))], ["2026-11-09", "2026-11-10"]);
});

test("what the thresholds should be: fills and mean mark taking only so much edge or so many dollars, and a line of advice that says not yet under 100 fills and names the least threshold that clears two standard errors over it", () => {
  const many = (n: number, low: number, high: number, more: Partial<CardSignal>): CardSignal[] => Array.from({ length: n }, (_, i) => sig(i % 2 ? low : high, more));
  assert.equal(CARD_ADVICE_FILLS, 100);

  // ---- 99 fills, every one ahead: not yet ----
  const few = summariseCards([handCard("2026-11-09", many(99, 100, 300, { edge: 300 }))]).found.all.thresholds.stale;
  assert.equal(few.edgeAdvice, "not yet: 99 fills so far, and 100 are needed");
  assert.equal(few.usdAdvice, "not yet: 99 fills so far, and 100 are needed");
  // one more: every signal has an edge of a cent or more, so the least threshold is named
  const enough = summariseCards([handCard("2026-11-09", many(100, 100, 300, { edge: 300 }))]).found.all.thresholds.stale;
  assert.equal(enough.edgeAdvice, "an edge of at least 1 cent: the mean mark is +2.00 cents on 100 fills, standard error 0.10 cents");
  assert.equal(enough.usdAdvice, "at least $10 on offer: the mean mark is +2.00 cents on 100 fills, standard error 0.10 cents");

  // ---- 110 offers 1.2 cents under that lose a cent, 120 offers 2.5 cents under that make one ----
  const small = many(110, -150, -50, { edge: 120, usd: 12_000_000 });
  const large = many(120, 50, 150, { edge: 250, usd: 30_000_000 });
  // split over two games, with an offer that had gone and one never known: counted as signals, not as fills
  const t = summariseCards([handCard("2026-11-09", [...small, sig("gone", { edge: 120 })]), handCard("2026-11-10", [...large, sig("unknown", { edge: 250, usd: 30_000_000 })])]).found.all.thresholds;
  assert.deepEqual(t.stale.byEdge, [
    // all of them: 230 fills, a mean of (120 - 110) / 230 of a cent, well inside two errors of nothing
    { atLeastCents: 1, signals: 232, fills: 230, meanCents: 0.04, seCents: 0.07 },
    { atLeastCents: 1.5, signals: 121, fills: 120, meanCents: 1, seCents: 0.05 },
    { atLeastCents: 2, signals: 121, fills: 120, meanCents: 1, seCents: 0.05 },
    { atLeastCents: 3, signals: 0, fills: 0, meanCents: null, seCents: null },
    { atLeastCents: 5, signals: 0, fills: 0, meanCents: null, seCents: null },
  ]);
  // the least edge that clears it is 1.5, not the 2 that also does
  assert.equal(t.stale.edgeAdvice, "an edge of at least 1.5 cents: the mean mark is +1.00 cents on 120 fills, standard error 0.05 cents");
  assert.deepEqual(t.stale.byUsd.map((r) => [r.atLeastUsd, r.signals, r.fills, r.meanCents]), [[10, 232, 230, 0.04], [25, 121, 120, 1], [50, 0, 0, null], [100, 0, 0, null]]);
  assert.equal(t.stale.usdAdvice, "at least $25 on offer: the mean mark is +1.00 cents on 120 fills, standard error 0.05 cents");
  // the two kinds are apart: none of these was the venue itself moving
  assert.equal(t.moved.edgeAdvice, "not yet: 0 fills so far, and 100 are needed");

  // ---- fills enough and no threshold ahead: said as it is ----
  const losing = summariseCards([handCard("2026-11-09", small)]).found.all.thresholds.stale;
  assert.equal(losing.edgeAdvice, "not yet: 110 fills so far, and at no edge is the mean mark above nothing by 2 standard errors");
  assert.equal(losing.usdAdvice, "not yet: 110 fills so far, and at no size is the mean mark above nothing by 2 standard errors");
  // a threshold with too few fills is not named, however far ahead: 99 large among 110 small
  const thin = summariseCards([handCard("2026-11-09", [...small, ...many(99, 50, 150, { edge: 250 })])]).found.all.thresholds.stale;
  // 50 at +1.50 and 49 at +0.50
  assert.deepEqual([thin.byEdge[1].fills, thin.byEdge[1].meanCents], [99, 1.01]);
  assert.equal(thin.edgeAdvice, "not yet: 209 fills so far, and at no edge is the mean mark above nothing by 2 standard errors");
});

test("who moves first over the season: the cards' jumps make the table the replay's summary makes of the games themselves, and by league", () => {
  const games = [cardGame({ sent: true }), cardGame({ key: "nba:DEN:GSW:2026-11-10", fromPlay: true }), cardGame({ key: "nhl:NYR:DET:2026-11-10", untilSec: 215, final: false })].map((text) => parsePlay(text));
  const parts = games.map((g) => analysePlay(g));
  const cards = games.map((g, i) => cardFrom(cardText(cardOf(g, parts[i]))) as PlayCard);
  const sum = summariseCards(cards);
  assert.deepEqual(sum.first.all, summarisePlay(parts).jumps);
  // Kalshi was first each time, by more than ProphetX's and Novig's read gap of a second could explain only against Novig
  assert.deepEqual([sum.first.all.count, sum.first.all.byVenue.map((v) => [v.venue, v.made, v.firstSeen])], [6, [["kalshi", 6, 6], ["novig", 6, 0], ["prophetx", 6, 0]]]);
  assert.deepEqual(sum.first.byLeague.map((l) => [l.league, l.games, l.jumps.count]), [["nba", 2, 4], ["nhl", 1, 2]]);
  assert.deepEqual(sum.first.byLeague[1].jumps, summarisePlay([parts[2]]).jumps);
});

test("the books and the fair price over the season: a card keeps what its game's working made of both, through its file unchanged, and the cards add up to what the games themselves do", async () => {
  // three games with the sportsbooks' prices in their record and one without
  const texts = [cardGame({ books: true, sent: true }), cardGame({ key: "nba:DEN:GSW:2026-11-10", books: true, fromPlay: true }), cardGame({ key: "nhl:NYR:DET:2026-11-10", books: true, untilSec: 215, final: false }), cardGame({ key: "nhl:BOS:TOR:2026-11-11" })];
  const games = texts.map((text) => parsePlay(text));
  const parts = games.map((g) => playWhole(g));
  const cards = games.map((g, i) => cardFrom(cardText(cardOf(g, parts[i]))) as PlayCard);
  cards.forEach((card, i) => {
    assert.deepEqual(card.ref, parts[i].ref ?? null);
    assert.deepEqual(card.fair, parts[i].fair);
  });
  assert.deepEqual(cards.map((c) => [c.ref === null, c.fair === null]), [[false, false], [false, false], [false, false], [true, false]]);

  const sum = summariseCards(cards);
  assert.deepEqual(sum.books, summariseRef(parts));
  assert.deepEqual(sum.fair, summariseFair(parts));

  // ---- by hand: six jumps in play in the three games (two in each), and Pinnacle back at the new price 2 s before Kalshi each time ----
  const [pin, dk] = sum.books.books;
  assert.deepEqual([sum.books.games, sum.books.of, pin.book, pin.games, pin.marginCents], [3, 4, "pinnacle", 3, 2]);
  assert.deepEqual(pin.jumps, { seen: 6, made: 6, timed: 6, first: 6, firstClear: 6, offFirst: 6, offTimed: 6, offAlready: 0, owed: 0, behindFirstMs: -3000, offAheadMs: 3000, offBehindFirstMs: -3000, offForMs: 1000 });
  assert.deepEqual(pin.pairs, [{ venue: "kalshi", both: 6, bookFirst: 6, venueFirst: 0, tooClose: 0, venueBehindMs: 3000 }]);
  // off its board for a second each time, and back six cents from where it left; Kalshi is read 10 s either side of five of them (the sixth is 8 s from the end of its record)
  assert.deepEqual([pin.off.count, pin.off.lifeMs, pin.off.cameBack, pin.off.cameBackMoved, pin.off.venues.map((v) => [v.venue, v.known, v.movedBefore, v.movedAfter])], [6, 1000, 6, 6, [["kalshi", 5, 0, 5]]]);
  // DraftKings 6 s after Kalshi: how finely the feed reads it was not measured, so that is too close to call
  assert.deepEqual([dk.book, dk.jumps.made, dk.jumps.first, dk.jumps.behindFirstMs, dk.pairs.map((x) => [x.venue, x.both, x.bookFirst, x.venueFirst, x.tooClose])], ["draftkings", 6, 0, 6000, [["kalshi", 6, 0, 0, 6]]]);
  // the fair price: every game is in it, and of single prices Kalshi follows Pinnacle
  assert.equal(sum.fair.games, 4);
  const follows = (source: string): number | null | undefined => sum.fair.rows.find((r) => r.target === "kalshi" && r.phase === "play" && r.source === source)?.at[1].closed;
  assert.ok((follows("book:pinnacle") as number) > 0.9 && (follows("median") as number) < 0.1);
  assert.ok(sum.fair.reading.some((line) => line.includes("Kalshi follows Pinnacle more than Pinnacle follows Kalshi")));
  assert.ok(sum.fair.reading.some((line) => line.startsWith("4 games so far: under 20")));

  // ---- one league alone: the one hockey game with books ----
  const nhl = summariseCards(cards, { league: "nhl" });
  assert.deepEqual([nhl.books.games, nhl.books.of, nhl.books.books[0].jumps.made, nhl.fair.games], [1, 2, 2, 2]);

  // ---- a card made of the replay alone has neither, and adds nothing; one whose books are not the lists is no card ----
  const plain = cardFrom(cardText(cardOf(games[0], analysePlay(games[0])))) as PlayCard;
  assert.deepEqual([plain.ref, plain.fair], [null, null]);
  assert.deepEqual([summariseCards([plain]).books.games, summariseCards([plain]).fair.games], [0, 0]);
  assert.equal(cardFrom(cardText({ ...cards[0], ref: { books: "none" } } as never)), null);
  assert.equal(cardFrom(cardText({ ...cards[0], fair: { cells: [] } } as never)), null);

  // ---- the store works a game whole, so the card it makes holds both ----
  const dir = join(tmp("books"), "play");
  const now = at(3 * 3600);
  gameFile(dir, NAME, texts[0], now, 10 * 60_000);
  const store = new PlayCards(dir);
  assert.deepEqual((await store.build(listPlayFiles(dir), { open: new Set(), nowMs: now })).built.map((b) => b.game), [NAME]);
  const made = store.read(NAME) as PlayCard;
  assert.deepEqual([made.ref, made.fair], [cards[0].ref, cards[0].fair]);

  // ---- the page: both sections, of every card whichever count is shown ----
  const page = renderPlayCardHtml({ base: "/lockin", key: "k", nav: "", label: "", days: 30, cards: { onFile: 4, latest: null, madeNow: 0, beingRead: 0 }, scorecard: sum, games: [], show: { origin: null, venues: null } });
  for (const title of ["6 · The sportsbooks beside the venues, over these games", "7 · The fair price, tested over these games", "8 · The games"]) assert.ok(page.includes(title), title);
  assert.match(page, /<b>3<\/b> of 4 games in this window hold the sportsbooks' prices/);
  assert.match(page, /<td class="lbl">Pinnacle and Kalshi<\/td><td>6<small>too few to read<\/small><\/td><td>6<\/td><td>0<\/td><td>0<\/td><td>3 s<\/td>/);
  assert.ok(page.includes("Each jump of section 5, with each book timed by the first thing it said of the move"));
  assert.ok(page.includes("The signal rule of the replay with each way as the fair price"));
  assert.ok(!/[\u2013\u2014]/.test(page));
});

// ---------------------------------------------------------------------------
// the store
// ---------------------------------------------------------------------------

/** Write a game's file as it would stand `ageMs` before `nowMs`. */
function gameFile(dir: string, name: string, text: string, nowMs: number, ageMs: number): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${name}.play.jsonl`);
  writeFileSync(path, text);
  utimesSync(path, new Date(nowMs - ageMs), new Date(nowMs - ageMs));
  return path;
}
const cardStat = (dir: string, name: string): [number, number] => {
  const st = statSync(join(cardsDirOf(dir), `${name}.card.json`));
  return [st.size, st.mtimeMs];
};

test("the store: a game that is over is given a card once, written whole; it is made again only when the game's file or the rules are no longer the ones it was made from, and it outlives its game's file", async () => {
  const dir = join(tmp("store"), "play");
  const now = at(3 * 3600);
  const text = cardGame({ sent: true });
  const path = gameFile(dir, NAME, text, now, 10 * 60_000);
  // a second game still being read, and a third that stopped being written 20 minutes ago with no FINAL
  gameFile(dir, "nba_DEN_GSW_2026-11-09", cardGame({ key: "nba:DEN:GSW:2026-11-09" }), now, 60_000);
  gameFile(dir, "nba_HOU_LAC_2026-11-09", cardGame({ key: "nba:HOU:LAC:2026-11-09", final: false }), now, 20 * 60_000);
  const open = new Set(["nba_DEN_GSW_2026-11-09"]);
  const cards = new PlayCards(dir);

  // ---- the one that is over: its scoreboard said FINAL, though it was written ten minutes ago ----
  const first = await cards.build(listPlayFiles(dir), { open, nowMs: now });
  assert.deepEqual([first.ok, first.built.map((b) => [b.game, b.signals]), first.waiting, first.onFile, first.latest?.game, first.failures], [true, [[NAME, 14]], 0, 1, NAME, []]);
  assert.deepEqual(readdirSync(cardsDirOf(dir)), [`${NAME}.card.json`]);
  const card = cards.read(NAME) as PlayCard;
  // the store works the game whole: the replay's card, with the fair prices tested beside it (this game's record holds no sportsbook price)
  assert.deepEqual(card, { ...cardOfText(text), ref: null, fair: playWhole(parsePlay(text)).fair, file: { bytes: Buffer.byteLength(text), mtimeMs: statSync(path).mtimeMs, gz: false } });
  assert.equal(first.built[0].bytes, statSync(cards.pathOf(NAME)).size);
  assert.deepEqual(first.cards, [{ name: NAME, bytes: first.built[0].bytes, mtimeMs: statSync(cards.pathOf(NAME)).mtimeMs }]);
  // (its time is put a minute back, so a second writing would show whatever the step of the disk's clock)
  utimesSync(cards.pathOf(NAME), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  const made = cardStat(dir, NAME);

  // ---- nothing has changed: nothing is made, and the file is not written again ----
  const again = await cards.build(listPlayFiles(dir), { open, nowMs: now + 60_000 });
  assert.deepEqual([again.built, again.waiting, again.onFile], [[], 0, 1]);
  assert.deepEqual(cardStat(dir, NAME), made);
  // nor by a store that has only the disk to go by (the replay's thread was ended and started again)
  assert.deepEqual((await new PlayCards(dir).build(listPlayFiles(dir), { open, nowMs: now + 60_000 })).built, []);
  assert.deepEqual(cardStat(dir, NAME), made);

  // ---- gzipped by the hourly pass: the same lines under another name and time, and the card stands ----
  writeFileSync(`${path}.gz`, gzipSync(text));
  unlinkSync(path);
  const zipped = listPlayFiles(dir).find((f) => f.name === NAME);
  assert.deepEqual([zipped?.gz, playFileLineBytes(zipped as NonNullable<typeof zipped>)], [true, Buffer.byteLength(text)]);
  assert.deepEqual((await cards.build(listPlayFiles(dir), { open, nowMs: now + 120_000 })).built, []);
  assert.deepEqual(cardStat(dir, NAME), made);

  // ---- the game's file changes (it was written to again): the card is made again from it ----
  const longer = `${text}${JSON.stringify(["q", "k", "a", at(395), 0, 6700, 30_000, 6900, 30_000])}\n`;
  writeFileSync(`${path}.gz`, gzipSync(longer));
  const changed = await cards.build(listPlayFiles(dir), { open, nowMs: now + 180_000 });
  assert.deepEqual(changed.built.map((b) => b.game), [NAME]);
  assert.deepEqual([(cards.read(NAME) as PlayCard).file?.bytes, (cards.read(NAME) as PlayCard).file?.gz, (cards.read(NAME) as PlayCard).toMs], [Buffer.byteLength(longer), true, at(395)]);
  assert.deepEqual((await cards.build(listPlayFiles(dir), { open, nowMs: now + 240_000 })).built, []);

  // ---- a piece of the game written after the rest was gzipped holds fewer lines: it does not take the whole game's card ----
  writeFileSync(path, text.split("\n").slice(0, 40).join("\n") + "\n");
  assert.equal(listPlayFiles(dir).find((f) => f.name === NAME)?.gz, false);
  assert.deepEqual((await cards.build(listPlayFiles(dir), { open, nowMs: now + 300_000 })).built, []);
  assert.equal((cards.read(NAME) as PlayCard).counts.found, 12);
  unlinkSync(path);

  // ---- graded under other rules, with the game still on file: made again under today's ----
  cards.write(NAME, { ...(cards.read(NAME) as PlayCard), rules: { ...PLAY_RULES, size: 50 } });
  assert.equal((cards.read(NAME) as PlayCard).rules.size, 50);
  const regraded = await cards.build(listPlayFiles(dir), { open, nowMs: now + 360_000 });
  assert.deepEqual([regraded.built.map((b) => b.game), (cards.read(NAME) as PlayCard).rules.size], [[NAME], 100]);
  // and for other venues to place an order on
  const forNovig = await cards.build(listPlayFiles(dir), { open, tradable: ["novig"], nowMs: now + 420_000 });
  assert.deepEqual([forNovig.built.map((b) => b.game), (cards.read(NAME) as PlayCard).tradable], [[NAME], ["novig"]]);
  assert.deepEqual((await cards.build(listPlayFiles(dir), { open, tradable: ["novig"], nowMs: now + 480_000 })).built, []);
  await cards.build(listPlayFiles(dir), { open, nowMs: now + 540_000 });

  // ---- not over: one being read is left, and one with no FINAL waits until its file is an hour old ----
  assert.deepEqual(listCardFiles(dir).map((c) => c.name), [NAME]);
  assert.equal(PLAY_CLOSED_AFTER_MS, 3_600_000);
  const hourOn = await cards.build(listPlayFiles(dir), { open, nowMs: now + 41 * 60_000 });
  assert.deepEqual([hourOn.built.map((b) => b.game), hourOn.onFile], [["nba_HOU_LAC_2026-11-09"], 2]);
  assert.deepEqual([(cards.read("nba_HOU_LAC_2026-11-09") as PlayCard).final, (cards.read("nba_HOU_LAC_2026-11-09") as PlayCard).winner], [false, null]);
  // the game being read is let go: now it is over
  const letGo = await cards.build(listPlayFiles(dir), { open: new Set(), nowMs: now + 42 * 60_000 });
  assert.deepEqual([letGo.built.map((b) => b.game), letGo.onFile], [["nba_DEN_GSW_2026-11-09"], 3]);
  // the latest is the one last written (the others are put a minute back: a disk's clock ticks in steps)
  for (const name of [NAME, "nba_HOU_LAC_2026-11-09"]) utimesSync(cards.pathOf(name), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  assert.equal((await cards.build(listPlayFiles(dir), { open: new Set(), nowMs: now + 42 * 60_000 })).latest?.game, "nba_DEN_GSW_2026-11-09");

  // ---- the game's file leaves the disk: its card stays, and is still in the sum ----
  utimesSync(cards.pathOf(NAME), new Date(Date.now() - 120_000), new Date(Date.now() - 120_000));
  const kept = cardStat(dir, NAME);
  unlinkSync(`${path}.gz`);
  const after = await cards.build(listPlayFiles(dir), { open: new Set(), nowMs: now + 43 * 60_000 });
  assert.deepEqual([after.built, after.onFile], [[], 3]);
  assert.deepEqual(cardStat(dir, NAME), kept);
  const sum = cards.sum({ days: 30, nowMs: now });
  assert.deepEqual([sum.scorecard.games, sum.scorecard.signals, sum.unread, sum.games.map((g) => g.key).sort()], [3, { sent: 2, found: 36 }, 0, [KEY, "nba:DEN:GSW:2026-11-09", "nba:HOU:LAC:2026-11-09"]]);

  // ---- a card that cannot be read is said, and left out; nothing half written is left behind ----
  writeFileSync(cards.pathOf("nba_BAD_BAD_2026-11-09"), '{"v":1,');
  assert.deepEqual([cards.sum({ days: 30, nowMs: now }).scorecard.games, cards.sum({ days: 30, nowMs: now }).unread], [3, 1]);
  assert.equal(readdirSync(cardsDirOf(dir)).some((f) => f.endsWith(".tmp")), false);
});

test("the store works for a set time and a few games a pass, says how many are left, and says in words which game could not be given a card", async () => {
  const dir = join(tmp("store-budget"), "play");
  const now = at(3 * 3600);
  for (const [i, name] of ["nba_AAA_BBB_2026-11-09", "nba_CCC_DDD_2026-11-09", "nba_EEE_FFF_2026-11-09"].entries()) gameFile(dir, name, cardGame({ key: name.replace(/_/g, ":") }), now, (10 - i) * 60_000);
  // each look at the clock is ten seconds on: the first game of a pass is always worked, the next finds the 5 seconds spent
  let clock = 0;
  const timed = new PlayCards(dir, { budgetMs: 5_000, clock: () => (clock += 10_000) });
  // the oldest written first
  const one = await timed.build(listPlayFiles(dir), { nowMs: now });
  assert.deepEqual([one.built.map((b) => b.game), one.waiting, one.onFile], [["nba_AAA_BBB_2026-11-09"], 2, 1]);
  const two = await timed.build(listPlayFiles(dir), { nowMs: now });
  assert.deepEqual([two.built.map((b) => b.game), two.waiting, two.onFile], [["nba_CCC_DDD_2026-11-09"], 1, 2]);

  // so many games a pass and no more
  for (const f of readdirSync(cardsDirOf(dir))) unlinkSync(join(cardsDirOf(dir), f));
  const counted = new PlayCards(dir);
  const pass = await counted.build(listPlayFiles(dir), { nowMs: now, most: 2 });
  assert.deepEqual([pass.built.length, pass.waiting, pass.onFile], [2, 1, 2]);
  assert.deepEqual([(await counted.build(listPlayFiles(dir), { nowMs: now, most: 2 })).built.length, (await counted.build(listPlayFiles(dir), { nowMs: now, most: 2 })).built.length], [1, 0]);

  // a file with no head line is no game: said in words, once, and not tried again until it changes
  const bad = gameFile(dir, "nba_BAD_BAD_2026-11-09", `${JSON.stringify(["q", "k", "a", T0, 0, 4900, 100, 5100, 100])}\n`, now, 2 * 3_600_000);
  const failed = await counted.build(listPlayFiles(dir), { nowMs: now });
  assert.deepEqual([failed.built, failed.waiting, failed.failures], [[], 0, ["nba_BAD_BAD_2026-11-09: its file has no head line, so there is no saying which game it is"]]);
  assert.deepEqual((await counted.build(listPlayFiles(dir), { nowMs: now })).failures, failed.failures);
  // put right: carded, and the failure is no longer said
  writeFileSync(bad, cardGame({ key: "nba:BAD:BAD:2026-11-09" }));
  const mended = await counted.build(listPlayFiles(dir), { nowMs: now });
  assert.deepEqual([mended.built.map((b) => b.game), mended.failures, mended.onFile], [["nba_BAD_BAD_2026-11-09"], [], 4]);
});

// ---------------------------------------------------------------------------
// served
// ---------------------------------------------------------------------------

test("the scorecard is asked for like the rest of the play record: from the cards alone, over the last so many Eastern dates, for one league if asked, and a bad request is refused in words", async () => {
  assert.ok((PLAY_PATHS as readonly string[]).includes("/api/play/scorecard"));
  // the pass that makes cards is the keeper's own: worked where the rest is, and served to no one
  assert.deepEqual([(PLAY_WORK_PATHS as readonly string[]).includes(PLAY_CARD_PATHS.scorecard), (PLAY_WORK_PATHS as readonly string[]).includes(PLAY_CARD_PATHS.build), (PLAY_PATHS as readonly string[]).includes(PLAY_CARD_PATHS.build)], [true, true, false]);
  assert.deepEqual(PLAY_CARD_PATHS, { scorecard: "/api/play/scorecard", build: "/api/play/cards/build" });

  const dir = join(tmp("served"), "play");
  // "now" is the evening of the 12th, Eastern: games of the 9th, the 10th and the 12th
  const now = Date.parse("2026-11-13T02:00:00Z");
  gameFile(dir, NAME, cardGame({ sent: true }), now, 3 * 86_400_000);
  gameFile(dir, "nhl_NYR_DET_2026-11-10", cardGame({ key: "nhl:NYR:DET:2026-11-10" }), now, 2 * 86_400_000);
  gameFile(dir, "nba_DEN_GSW_2026-11-12", cardGame({ key: "nba:DEN:GSW:2026-11-12" }), now, 60_000);
  const work = new PlayWork(dir);
  const ask = async (query: string): Promise<{ status: number; body: Record<string, unknown> }> => work.answer("/api/play/scorecard", new URLSearchParams(query), now);

  // ---- the first request makes the cards that are missing, and answers from them ----
  const all = await ask("");
  const body = all.body as { ok: boolean; label: string; days: number; cards: { onFile: number; latest: { game: string } | null; madeNow: number; beingRead: number }; leftOut?: string; scorecard: PlayScorecard; games: Array<{ key: string; date: string; away: string; home: string; winner: string | null; found: number; sent: number }> };
  assert.deepEqual([all.status, body.ok, body.days, body.cards.onFile, body.cards.madeNow, body.cards.beingRead, body.leftOut], [200, true, PLAY_CARD_CAPS.days, 3, 3, 0, undefined]);
  assert.match(body.label, /^paper only: what the venues' books showed, after published taker fees, of the games that are over; no orders placed/);
  assert.equal(/[\u2013\u2014]/.test(JSON.stringify(body)), false);
  assert.deepEqual([body.scorecard.games, body.scorecard.nights, body.scorecard.from, body.scorecard.to, body.scorecard.signals], [3, 3, "2026-11-09", "2026-11-12", { sent: 2, found: 36 }]);
  // the games newest first
  assert.deepEqual(body.games.map((g) => [g.key, g.date, g.sent, g.found]), [["nba:DEN:GSW:2026-11-12", "2026-11-12", 0, 12], ["nhl:NYR:DET:2026-11-10", "2026-11-10", 0, 12], [KEY, "2026-11-09", 2, 12]]);
  assert.deepEqual(body.games[2], { key: KEY, date: "2026-11-09", game: "Cleveland Cavaliers at Charlotte Hornets", league: "nba", away: "CLE", home: "CHA", final: true, winner: "away", score: { away: 7, home: 0, period: 4, status: "FINAL" }, sent: 2, found: 12, gapsThatStood: 6, jumps: 3 });
  // asked again: nothing is made, and the answer is the same
  const again = await ask("");
  assert.deepEqual([(again.body.cards as { madeNow: number }).madeNow, again.body.scorecard], [0, body.scorecard]);

  // ---- from the cards alone: with every game's file gone the answer is the same ----
  for (const f of listPlayFiles(dir)) unlinkSync(f.path);
  const gone = await new PlayWork(dir).answer("/api/play/scorecard", new URLSearchParams(), now);
  assert.deepEqual([gone.body.scorecard, gone.body.games, (gone.body.cards as { onFile: number }).onFile], [body.scorecard, body.games, 3]);

  // ---- the last so many Eastern dates, today's among them ----
  const dates = async (query: string): Promise<string[]> => ((await ask(query)).body.scorecard as PlayScorecard).found.all.nights.rows.map((r) => r.date);
  assert.deepEqual([await dates("days=1"), await dates("days=3"), await dates("days=4"), await dates("days=366")], [["2026-11-12"], ["2026-11-10", "2026-11-12"], ["2026-11-09", "2026-11-10", "2026-11-12"], ["2026-11-09", "2026-11-10", "2026-11-12"]]);

  // ---- one league ----
  const nhl = await ask("league=NHL");
  assert.deepEqual([nhl.body.league, (nhl.body.scorecard as PlayScorecard).games, (nhl.body.games as Array<{ key: string }>).map((g) => g.key)], ["nhl", 1, ["nhl:NYR:DET:2026-11-10"]]);

  // ---- refused in words ----
  assert.deepEqual(await ask("days=0"), { status: 400, body: { ok: false, error: "days must be a whole number above 0 and at most 366." } });
  assert.deepEqual((await ask("days=367")).status, 400);
  assert.deepEqual((await ask("days=2.5")).status, 400);
  assert.deepEqual(await ask("league=n/a"), { status: 400, body: { ok: false, error: "league must be a league's short name, as nba or nhl." } });

  // ---- a game being read has no card, and the request says how many are ----
  gameFile(dir, "nba_MIN_SAC_2026-11-12", cardGame({ key: "nba:MIN:SAC:2026-11-12" }), now, 5_000);
  const reading = await ask("open=nba_MIN_SAC_2026-11-12");
  assert.deepEqual([(reading.body.cards as { onFile: number; beingRead: number }).onFile, (reading.body.cards as { beingRead: number }).beingRead, (reading.body.scorecard as PlayScorecard).games], [3, 1, 3]);
});

test("the page: every table says what it counts and the sample it stands on, one count at a time with the others a link away, and no dash that is not a minus", async () => {
  const dir = join(tmp("page"), "play");
  const now = Date.parse("2026-11-13T02:00:00Z");
  gameFile(dir, NAME, cardGame({ sent: true }), now, 3 * 86_400_000);
  gameFile(dir, "nhl_NYR_DET_2026-11-10", cardGame({ key: "nhl:NYR:DET:2026-11-10" }), now, 2 * 86_400_000);
  const r = await new PlayWork(dir).answer("/api/play/scorecard", new URLSearchParams(), now);
  const body = r.body as unknown as Pick<Parameters<typeof renderPlayCardHtml>[0], "label" | "days" | "league" | "cards" | "leftOut" | "scorecard" | "games">;
  const view = { ...body, base: "/lockin", key: "a key+with/signs", nav: "<nav>Internal</nav>", show: { origin: null, venues: null } };
  const html = renderPlayCardHtml(view);

  assert.match(html, /<h1>The scorecard<\/h1>/);
  assert.match(html, /<nav>Internal<\/nav>/);
  assert.equal(/[\u2013\u2014]/.test(html), false);
  // there are sent signals, so they are what is shown first, on the venues an order can be placed on
  assert.match(html, /Shown here: <b>what was sent<\/b> · <a href="\/lockin\/play\/scorecard\?k=a%20key%2Bwith%2Fsigns&amp;days=30&amp;origin=found&amp;venues=tradable">what the replay finds<\/a>, on <b>the venues an order can be placed on<\/b> · <a href="[^"]*&amp;origin=sent&amp;venues=all">every venue<\/a>/);
  // each table says what it counts and what it stands on
  assert.match(html, /Counts every signal the live engine sent on the venues an order can be placed on \(Kalshi and Polymarket US\)\. It stands on 0 signals in 2 games, 0 of them filled and marked\./);
  assert.match(html, /<a href="\/lockin\/play\?k=a%20key%2Bwith%2Fsigns">Back to the games in play<\/a>/);
  assert.match(html, /The same as data, all four counts: <a href="\/lockin\/api\/play\/scorecard\?k=a%20key%2Bwith%2Fsigns&amp;days=30">scorecard<\/a>/);

  // what the replay finds, on every venue: the figures of the splits above
  const all = renderPlayCardHtml({ ...view, show: { origin: "found", venues: "all" } });
  assert.match(all, /Counts every signal the replay finds on every venue read\. It stands on 24 signals in 2 games, 18 of them filled and marked\./);
  for (const title of ["1 · In all", "2 · Split by what the game and the signal were", "By league", "By kind", "By venue", "By size of edge", "Before the start or in play", "By period", "By margin", "By fair price", "Just ahead of a score being shown, or not", "Kind crossed with size of edge", "3 · By night", "4 · What the thresholds should be", "5 · Who moves first, over these games", "6 · The sportsbooks beside the venues, over these games", "7 · The fair price, tested over these games", "8 · The games"]) assert.ok(all.includes(title), title);
  assert.match(all, /Counts every signal the replay finds on every venue read, sorted by the score of the signal&#39;s own club less the other&#39;s, as the scoreboard showed it then: 24 signals in 5 rows, each row standing on its own marked fills\. The margin is the signal&#39;s own club&#39;s score less the other&#39;s/);
  // five behind is a little in the NBA and a lot in the NHL
  assert.match(all, /<td class="lbl" style="white-space:normal">behind by a lot<\/td><td>4<\/td>/);
  assert.match(all, /<td class="lbl" style="white-space:normal">behind by a little<\/td><td>4<\/td>/);
  // the games, each with the club that won
  assert.match(all, /<td class="lbl">Cleveland Cavaliers at Charlotte Hornets<small>nhl:NYR:DET:2026-11-10<\/small><\/td><td>2026-11-10<\/td><td>7 to 0<small>final<\/small><\/td><td>NYR<\/td><td>0<\/td><td>12<\/td><td>6<\/td><td>3<\/td>/);
  assert.match(all, /too few to read/);
  assert.match(all, /The least edge: <b>not yet: 6 fills so far, and 100 are needed<\/b>\./);
  assert.match(all, /This is advice for a person to read: nothing here changes what the live engine sends for\./);
  assert.match(all, /the mean night over the standard deviation of a night <b>[^<]+<\/b>, over 2 nights \(<b class="warm">too few to read<\/b>: under 20 nights this says little\)/);
  assert.match(all, /what finance calls a Sharpe ratio/);
  assert.match(all, /Counts every jump in the cards: the middle price across the venues moving 3¢ or more inside 30 seconds and staying moved\. 6 jumps in 2 games/);
  assert.match(all, /<h3>NHL: 3 jumps in 1 game<\/h3>/);
  assert.equal(/[\u2013\u2014]/.test(all), false);
  // nothing in a table is a bare NaN or undefined
  assert.equal(/NaN|undefined/.test(all), false);

  // no card at all: the page says so and still stands
  const empty = renderPlayCardHtml({ ...view, cards: { onFile: 0, latest: null, madeNow: 0, beingRead: 1 }, games: [], scorecard: summariseCards([]) });
  assert.match(empty, /No finished game has a card in the last 30 days\./);
  assert.equal(/NaN|undefined|[\u2013\u2014]/.test(empty), false);
});

// ---------------------------------------------------------------------------
// the keeper: its pass, /healthz and the page
// ---------------------------------------------------------------------------

const KEEPER_KEY = "a-recorder-key-0123456789";
const none: SideQuote = { bidCents: 0, askCents: 0, bidQty: 0, askQty: 0 };
const listing = (venue: Venue, id: string): VenueListing => ({ venue, id, away: none, home: none, feeTheta: 0.07, awayName: "Nuggets", homeName: "Warriors" });
const boardGame = (startMs: number, key: string): Game => ({ key, league: "nba", awayCode: key.split(":")[1], homeCode: key.split(":")[2], awayName: "Denver Nuggets", homeName: "Golden State Warriors", startsAt: new Date(startMs).toISOString(), startSource: "venue", listings: [listing("kalshi", "kalshi-1"), listing("novig", "novig-1")] });
function handSource(): PlaySource {
  return { what: "novig", watch() {}, start(_sink: PlaySink) {}, stop() {}, health: () => ({ feed: "by hand" }) };
}
interface Out {
  status: number;
  body: string;
}
function askKeeper(keeper: PlayKeeper, path: string): Promise<Out> {
  return new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error(`${path}: no answer`)), 5000);
    const out: Out = { status: 0, body: "" };
    const res = new PassThrough() as PassThrough & { writeHead: (status: number, headers?: Record<string, string>) => unknown };
    res.writeHead = (status) => ((out.status = status), res);
    const chunks: Buffer[] = [];
    res.on("data", (c: Buffer) => chunks.push(c));
    res.on("end", () => {
      clearTimeout(late);
      out.body = Buffer.concat(chunks).toString("utf8");
      resolve(out);
    });
    playKeeperRoute(keeper, { key: KEEPER_KEY, keyNote: null }, { url: path, method: "GET", headers: {} }, res as unknown as ServerResponse);
  });
}
const until = async (what: string, ok: () => boolean, ms = 4000): Promise<void> => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

test("the keeper asks for cards in its ten-minute pass and does no more than ask: on the replay's thread, only when there is a game to card, never for a game being read; /healthz says how many cards are on file, the latest, and any failure in words", async () => {
  const dataDir = tmp("keeper");
  const dir = join(dataDir, "play");
  let now = at(2 * 3600);
  // a request through the service is timed by the real clock, so these games carry today's Eastern date
  const DAY = cardDate(Date.now());
  const NAME = `nba_CLE_CHA_${DAY}`;
  gameFile(dir, NAME, cardGame({ sent: true, key: `nba:CLE:CHA:${DAY}` }), now, 10 * 60_000);
  let fails = "";
  const asked: string[] = [];
  // the replay's thread, stood in for by the same work on this thread, so what is asked of it can be seen
  const work = new PlayWork(dir);
  const replay: ReplayReader = {
    answer: async (path, params, nowMs) => {
      asked.push(`${path}?${params}`);
      if (fails) throw new Error(fails);
      return work.answer(path, params, nowMs);
    },
    stop: async () => {},
    health: () => ({ running: true }),
  };
  let board: Game[] = [];
  const logged: string[] = [];
  const keeper = new PlayKeeper({ dataDir, play: { sources: [handSource()] }, cryptocomFee: { theta: 0, flatCents: 2 }, cryptocom: { source: null }, now: () => now, log: (line) => logged.push(line), replay, board: async (_n, health) => ((health.kalshi = { ok: true, ms: 5 }), board) });
  const cards = (): { onFile: number; latest: { game: string; at: string } | null; lastPassAt: string | null; passes: number; madeAtLastPass?: number; stillToMake?: number; failure?: string } => (keeper.health(now) as { cards: ReturnType<typeof cards> }).cards;
  const pass = async (what: string, done: () => boolean): Promise<void> => {
    await keeper.cycle(now);
    await until(what, done);
  };

  // ---- before any pass: nothing on file, and nothing asked ----
  assert.deepEqual(cards(), { onFile: 0, latest: null, lastPassAt: null, passes: 0 });

  // ---- the first pass: the finished game is given a card, on the thread ----
  await pass("the first card", () => cards().passes === 1);
  // the live engine is off here, so the venues an order can be placed on are left to the store
  assert.deepEqual(asked, ["/api/play/cards/build?open="]);
  now += 11_000;
  const first = cards();
  assert.deepEqual([first.onFile, first.latest?.game, first.madeAtLastPass, first.stillToMake, first.failure, first.lastPassAt], [1, NAME, 1, 0, undefined, new Date(at(2 * 3600)).toISOString()]);
  assert.equal(first.latest?.at, new Date(statSync(join(cardsDirOf(dir), `${NAME}.card.json`)).mtimeMs).toISOString());
  assert.ok(logged.some((l) => new RegExp(`^\\[play-keeper\\] scorecard: 1 card made \\(${NAME} \\d+ ms\\), 1 on file$`).test(l)), logged.join("\n"));

  // (put a minute back, so the next card made is the latest whatever the step of the disk's clock)
  utimesSync(join(cardsDirOf(dir), `${NAME}.card.json`), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));

  // ---- the next passes: the folder holds nothing new to card, so the thread is not woken ----
  now += KEEPER_MAINTAIN_EVERY_MS;
  await keeper.cycle(now);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual([asked.length, cards().passes], [1, 1]);

  // ---- a game being read is named to the thread and gets no card; a pass that fails is said in words ----
  board = [boardGame(now + PLAY_LEAD_MS, `nba:DEN:GSW:${DAY}`)];
  gameFile(dir, `nba_DEN_GSW_${DAY}`, cardGame({ key: `nba:DEN:GSW:${DAY}` }), now, 1000);
  gameFile(dir, `nba_HOU_LAC_${DAY}`, cardGame({ key: `nba:HOU:LAC:${DAY}` }), now, 30 * 60_000);
  fails = "the replay's thread stopped: out of memory";
  now += KEEPER_MAINTAIN_EVERY_MS;
  await pass("the refusal", () => Boolean(cards().failure));
  assert.equal(keeper.state(now).state, "keeping");
  assert.deepEqual(asked.slice(1), [`/api/play/cards/build?open=nba_DEN_GSW_${DAY}`]);
  now += 11_000;
  assert.match(cards().failure as string, /^the last pass was refused: The replay could not be worked \(the replay's thread stopped: out of memory\)\. It is not worked on the recorder's own thread while a game is being read; ask again\.$/);
  assert.equal(cards().onFile, 1);
  // the next pass tries again, and the failure is no longer said
  fails = "";
  now += KEEPER_MAINTAIN_EVERY_MS;
  await pass("the second card", () => cards().passes === 3 && !cards().failure);
  now += 11_000;
  assert.deepEqual([cards().onFile, cards().latest?.game, cards().madeAtLastPass, cards().failure, existsSync(join(cardsDirOf(dir), `nba_DEN_GSW_${DAY}.card.json`))], [2, `nba_HOU_LAC_${DAY}`, 1, undefined, false]);

  // ---- the data and the page, behind the key; the request cannot say which games are being read or where an order can be placed ----
  const data = await askKeeper(keeper, `/api/play/scorecard?k=${KEEPER_KEY}&days=30&open=&tradable=novig`);
  assert.equal(data.status, 200);
  assert.equal(asked[asked.length - 1], `/api/play/scorecard?k=${KEEPER_KEY}&days=30&open=nba_DEN_GSW_${DAY}`);
  const body = JSON.parse(data.body) as { cards: { onFile: number; beingRead: number }; scorecard: PlayScorecard };
  assert.deepEqual([body.cards, body.scorecard.games, body.scorecard.tradable], [{ onFile: 2, latest: cards().latest, madeNow: 0, beingRead: 1 }, 2, ["kalshi", "polymarket_us"]]);
  const page = await askKeeper(keeper, `/play/scorecard?k=${KEEPER_KEY}`);
  assert.equal(page.status, 200);
  assert.match(page.body, /<h1>The scorecard<\/h1>/);
  assert.match(page.body, /Games added up <b>2<\/b>/);
  assert.match(page.body, /Being read now <b>1<\/b>/);
  assert.equal((await askKeeper(keeper, "/play/scorecard")).status, 404);
  assert.equal((await askKeeper(keeper, "/api/play/scorecard?k=not-the-key-0123456789abc")).status, 404);
  // refused while a game is being read: the page says so with the status the data has, which is not that of a page that is not there
  fails = "memory is short";
  const refusedData = await askKeeper(keeper, `/api/play/scorecard?k=${KEEPER_KEY}`);
  const refusedPage = await askKeeper(keeper, `/play/scorecard?k=${KEEPER_KEY}`);
  assert.deepEqual([refusedData.status, refusedPage.status], [503, 503]);
  assert.match(refusedPage.body, /^The replay could not be worked \(memory is short\)\. It is not worked on the recorder's own thread while a game is being read; ask again\.$/);
  fails = "";
  // the pass that makes cards is not an address anyone can ask
  assert.equal((await askKeeper(keeper, `/api/play/cards/build?k=${KEEPER_KEY}`)).status, 404);
  assert.deepEqual([(await askKeeper(keeper, `/play/scorecard?k=${KEEPER_KEY}&days=900`)).status, (await askKeeper(keeper, `/play/scorecard?k=${KEEPER_KEY}&days=900`)).body], [400, "days must be a whole number above 0 and at most 366."]);
  // the in-play page links to it
  const inPlay = await askKeeper(keeper, `/play?k=${KEEPER_KEY}`);
  assert.match(inPlay.body, new RegExp(`<a href="/play/scorecard\\?k=${KEEPER_KEY}">the scorecard</a>`));
  keeper.stop();

  // ---- with no thread to ask, no card is made while a game is being read: the recorder's own thread is not spent on it ----
  const aloneDir = tmp("keeper-alone");
  gameFile(join(aloneDir, "play"), NAME, cardGame({ key: `nba:CLE:CHA:${DAY}` }), now, 10 * 60_000);
  const alone = new PlayKeeper({ dataDir: aloneDir, play: { sources: [handSource()] }, cryptocomFee: { theta: 0, flatCents: 2 }, cryptocom: { source: null }, now: () => now, log: () => {}, replay: null, board: async (_n, health) => ((health.kalshi = { ok: true, ms: 5 }), board) });
  await alone.cycle(now);
  await until("the pass that was not made", () => Boolean((alone.health(now) as { cards: { failure?: string } }).cards.failure));
  assert.deepEqual((alone.health(now) as { cards: unknown }).cards, { onFile: 0, latest: null, lastPassAt: null, passes: 0, failure: "no card was made at the last pass: there is no thread to make it on while a game is being read" });
  assert.equal(existsSync(cardsDirOf(join(aloneDir, "play"))), false);
  alone.stop();
});

test("the replay's own thread makes the cards and adds them up: the real worker, asked as the keeper asks it", async () => {
  const dir = join(tmp("thread"), "play");
  const now = at(3 * 3600);
  gameFile(dir, NAME, cardGame({ sent: true }), now, 10 * 60_000);
  gameFile(dir, "nba_DEN_GSW_2026-11-09", cardGame({ key: "nba:DEN:GSW:2026-11-09" }), now, 1000);
  const thread = new PlayThread({ dir, log: () => {} });
  after(() => thread.stop());
  const built = await thread.answer(PLAY_CARD_PATHS.build, new URLSearchParams({ open: "nba_DEN_GSW_2026-11-09", tradable: "kalshi,novig" }), now);
  const body = built.body as unknown as CardsBuilt;
  assert.deepEqual([built.status, body.ok, body.built.map((b) => [b.game, b.signals]), body.waiting, body.onFile, body.failures], [200, true, [[NAME, 14]], 0, 1, []]);
  // made on the thread, and on the disk for anyone
  const card = new PlayCards(dir).read(NAME) as PlayCard;
  assert.deepEqual([card.key, card.tradable, card.signals.filter((s) => s.tradable).length], [KEY, ["kalshi", "novig"], 8]);
  const sum = await thread.answer(PLAY_CARD_PATHS.scorecard, new URLSearchParams({ days: "30", open: "nba_DEN_GSW_2026-11-09", tradable: "kalshi,novig" }), now);
  assert.deepEqual([sum.status, (sum.body.scorecard as PlayScorecard).games, (sum.body.scorecard as PlayScorecard).signals, (sum.body.cards as { madeNow: number }).madeNow], [200, 1, { sent: 2, found: 12 }, 0]);
  // the same as worked here
  assert.deepEqual(sum.body.scorecard, JSON.parse(JSON.stringify(summariseCards([card]))));
});

// ---------------------------------------------------------------------------
// the copy elsewhere
// ---------------------------------------------------------------------------

/** A bucket in memory that speaks as much of the S3 API as the archive uses. Nothing leaves this process. */
function memoryBucket(): { fetchImpl: typeof fetch; objects: Map<string, { body: Buffer; sha256: string; type: string }>; puts: string[]; refuse: number } {
  const self = {
    objects: new Map<string, { body: Buffer; sha256: string; type: string }>(),
    puts: [] as string[],
    refuse: 0,
    fetchImpl: (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const object = decodeURIComponent(new URL(String(input)).pathname.replace(/^\/[^/]+\//, ""));
      const headers = new Headers(init?.headers);
      if (self.refuse) return new Response(null, { status: self.refuse });
      if (init?.method === "PUT") {
        self.puts.push(object);
        self.objects.set(object, { body: Buffer.from(init.body as Buffer), sha256: headers.get("x-amz-meta-sha256") ?? "", type: headers.get("content-type") ?? "" });
        return new Response(null, { status: 200 });
      }
      const had = self.objects.get(object);
      return had ? new Response(null, { status: 200, headers: { "content-length": String(had.body.length), "x-amz-meta-sha256": had.sha256 } }) : new Response(null, { status: 404 });
    }) as typeof fetch,
  };
  return self;
}

test("the copy elsewhere: each card is sent to the bucket once under the game's date, counted as held only when the bucket says it holds those bytes, and sent again when it is made again", async () => {
  const dir = join(tmp("archive"), "play");
  const now = at(3 * 3600);
  gameFile(dir, NAME, cardGame({ sent: true }), now, 10 * 60_000);
  const cards = new PlayCards(dir);
  await cards.build(listPlayFiles(dir), { nowMs: now });
  const bucket = memoryBucket();
  const logged: string[] = [];
  const archive = new PlayArchive({ endpoint: "https://bucket.example", bucket: "games-bucket", region: "auto", accessKeyId: "AKIDSTANDIN", secretAccessKey: "stand-in-secret-not-a-real-one", prefix: "play" }, dir, { fetchImpl: bucket.fetchImpl, now: () => now, log: (line) => logged.push(line) });

  // ---- sent once, as it stands on the disk ----
  assert.deepEqual(await archive.passCards(listCardFiles(dir)), { sent: 1, found: 0, failed: 0 });
  const object = `play/cards/2026-11-09/${NAME}.card.json`;
  assert.deepEqual([bucket.puts, bucket.objects.get(object)?.type, bucket.objects.get(object)?.body.equals(readFileSync(cards.pathOf(NAME)))], [[object], "application/json", true]);
  assert.equal((archive.health() as { cardsHeld: number }).cardsHeld, 1);
  assert.deepEqual(await archive.passCards(listCardFiles(dir)), { sent: 0, found: 0, failed: 0 });
  assert.equal(bucket.puts.length, 1);
  // the manifest says so, beside the games it holds, and holds no key
  const manifest = JSON.parse(readFileSync(join(dir, ARCHIVE_MANIFEST), "utf8")) as { files: Record<string, unknown>; cards: Record<string, { object: string; bytes: number; mtimeMs: number }> };
  assert.deepEqual([manifest.files, Object.keys(manifest.cards), manifest.cards[NAME].object, manifest.cards[NAME].bytes], [{}, [NAME], object, statSync(cards.pathOf(NAME)).size]);
  assert.equal(/stand-in-secret|AKIDSTANDIN/.test(readFileSync(join(dir, ARCHIVE_MANIFEST), "utf8") + logged.join("\n") + JSON.stringify(archive.health())), false);

  // ---- after a lost manifest: found already there, and not sent again ----
  unlinkSync(join(dir, ARCHIVE_MANIFEST));
  const fresh = new PlayArchive({ endpoint: "https://bucket.example", bucket: "games-bucket", region: "auto", accessKeyId: "AKIDSTANDIN", secretAccessKey: "stand-in-secret-not-a-real-one", prefix: "play" }, dir, { fetchImpl: bucket.fetchImpl, now: () => now, log: () => {} });
  assert.deepEqual([await fresh.passCards(listCardFiles(dir)), bucket.puts.length], [{ sent: 0, found: 1, failed: 0 }, 1]);

  // ---- made again (other venues to place an order on): sent again in its place ----
  await cards.build(listPlayFiles(dir), { tradable: ["novig"], nowMs: now + 60_000 });
  assert.deepEqual(await fresh.passCards(listCardFiles(dir)), { sent: 1, found: 0, failed: 0 });
  assert.deepEqual([bucket.puts, bucket.objects.get(object)?.body.equals(readFileSync(cards.pathOf(NAME)))], [[object, object], true]);

  // ---- a bucket that refuses: not held, said in words, and waited on like a game ----
  bucket.refuse = 403;
  gameFile(dir, "nba_DEN_GSW_2026-11-09", cardGame({ key: "nba:DEN:GSW:2026-11-09" }), now, 10 * 60_000);
  await cards.build(listPlayFiles(dir), { tradable: ["novig"], nowMs: now + 120_000 });
  assert.deepEqual(await fresh.passCards(listCardFiles(dir)), { sent: 0, found: 0, failed: 1 });
  const health = fresh.health() as { cardsHeld: number; lastError: string };
  assert.deepEqual([health.cardsHeld, health.lastError], [1, "the card of nba_DEN_GSW_2026-11-09: HEAD answered 403 (the key is refused for this bucket, or this machine's clock is off)"]);
  bucket.refuse = 0;
  // inside the wait nothing is tried
  assert.deepEqual([await fresh.passCards(listCardFiles(dir)), bucket.puts.length], [{ sent: 0, found: 0, failed: 0 }, 2]);
});
