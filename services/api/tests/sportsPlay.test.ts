/**
 * The play record: every venue's book of a game in play with the score beside it, the fast
 * reads that fill it, the recorder that decides which games are read, and the replay that
 * turns a game's file into who moved first, how long a gap lived, and what a stale price was
 * worth. Every figure asserted in the replay is worked by hand in the comment above it.
 *
 * No test here reaches a venue: each read is answered by a stand-in.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
// @ts-ignore the repo carries no type declarations for `ws`
import { WebSocketServer } from "ws";

import { streamKeyFromEnv, type StreamKey } from "../src/btcCurve/macro/stream";
import type { BookTick, PriceSource } from "../src/sportsVenues/bookWatch";
import { PLAY_CAPS, PLAY_PATHS, SportsCollector, playFromEnv } from "../src/sportsVenues/collector";
import { cardOf } from "../src/sportsVenues/playCard";
import { playWhole } from "../src/sportsVenues/playFair";
import { playThrough } from "../src/sportsVenues/playLive";
import { PLAY_AHEAD_FLUSH_MS, PLAY_AHEAD_SEEN_EVERY_MS, PLAY_AHEAD_SIZE_EVERY_MS, PLAY_CLOSED_AFTER_MS, PlayRecord, listPlayFiles, parsePlay, playAheadCounts, playFileKey, readPlayFile, type PlayHead, type PlayQuote, type PlayScore } from "../src/sportsVenues/playRecord";
import { PLAY_AFTER_FINAL_MS, PLAY_AHEAD_MAX_MS, PLAY_AHEAD_UNLISTED_MS, PLAY_LEAD_MS, PlayRecorder, playHeadOf } from "../src/sportsVenues/playRecorder";
import { playAheadFrom } from "../src/sportsVenues/playService";
import { PlayWork } from "../src/sportsVenues/playWork";
import { PLAY_CLOCK_MAX_LATE_MS, PLAY_CLOCK_USUAL_MAX_MS, PLAY_RULES, analysePlay, playOwnTimes, playRulesFrom, playView, summarisePlay } from "../src/sportsVenues/playReplay";
import { KalshiPlay, PolyUsPlay, ScoreFeed, scoreRowFor, scoreRowsOf, type PlaySink, type PlaySource } from "../src/sportsVenues/playSources";
import { LEAGUE_TEMPLATES } from "../src/eventCollar/crossVenue/resolutionWhitelist";
import type { Game, Side, SideQuote, Venue, VenueListing } from "../src/sportsVenues/types";

const NBA = LEAGUE_TEMPLATES.find((t) => t.league === "nba")!;
const T0 = Date.parse("2026-11-10T00:30:00Z");
const KEY = "nba:CLE:CHA:2026-11-09";
const TICKERS = ["KXNBAGAME-26NOV09CLECHA-CLE", "KXNBAGAME-26NOV09CLECHA-CHA"];
const SLUG = "aec-nba-cle-cha-2026-11-09";
const INTERNAL = "an-internal-key-0123456789";
const READER = "a-reader-key-0123456789";
const tmp = (name: string): string => mkdtempSync(join(tmpdir(), `sv-play-${name}-`));
const none: SideQuote = { bidCents: 0, askCents: 0, bidQty: 0, askQty: 0 };
const listing = (venue: Venue, id: string, feeTheta: number, more: Partial<VenueListing> = {}): VenueListing => ({ venue, id, away: none, home: none, feeTheta, awayName: "Cavaliers", homeName: "Hornets", ...more });
const gameAt = (startMs: number, key = KEY, listings?: VenueListing[]): Game => ({
  key,
  league: "nba",
  awayCode: "CLE",
  homeCode: "CHA",
  awayName: "Cleveland Cavaliers",
  homeName: "Charlotte Hornets",
  startsAt: new Date(startMs).toISOString(),
  startSource: "venue",
  listings: listings ?? [
    listing("kalshi", TICKERS.join("|"), 0.07),
    listing("polymarket_us", SLUG, 0.095),
    listing("novig", "nv-1", 0.03, { feeThetaLive: 0.06 }),
    listing("prophetx", "17:219", 0, { feeGain: 0.02 }),
    listing("cryptocom", "NBA-00002-261109-M", 0, { feeFlatCents: 2 }),
  ],
});
const GAME = gameAt(T0);
const HEAD: PlayHead = playHeadOf(GAME);
const q = (ms: number, bid: number, bidQty: number, ask: number, askQty: number, venueMs = 0): PlayQuote => ({ ms, venueMs, bid, bidQty, ask, askQty });
const linesOf = (dir: string, key = KEY): unknown[] => readFileSync(join(dir, `${playFileKey(key)}.play.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const until = async (what: string, ok: () => boolean, ms = 4000): Promise<void> => {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Everything a source hands on, in the order it came. */
function catcher(): PlaySink & { got: unknown[][] } {
  const got: unknown[][] = [];
  return {
    got,
    quote: (venue, key, side, _ms, venueMs, quote) => void got.push(["q", venue, key, side, venueMs, quote.bidCents, quote.bidQty, quote.askCents, quote.askQty]),
    read: (venue, key, _ms, _rtMs, how) => void got.push(["k", venue, key, how]),
    trade: (venue, key, side, ms, priceCents, qty, buy) => void got.push(["t", venue, key, side, ms, priceCents, qty, buy]),
    hole: (venue, key, _ms, why) => void got.push(["h", venue, key, why]),
    score: (key, s) => void got.push(["s", key, s.away, s.home, s.period, s.clock, s.status, s.note, s.situation]),
  };
}

test("the head of a game's file: each venue's own id, the fee a taker pays in play, and the fee before the start where it is another", () => {
  assert.equal(playFileKey(KEY), "nba_CLE_CHA_2026-11-09");
  assert.equal(playFileKey("../etc/passwd"), null);
  assert.deepEqual(HEAD, {
    key: KEY,
    league: "nba",
    awayCode: "CLE",
    homeCode: "CHA",
    awayName: "Cleveland Cavaliers",
    homeName: "Charlotte Hornets",
    startMs: T0,
    venues: {
      kalshi: { id: TICKERS.join("|"), fee: { theta: 0.07 } },
      polymarket_us: { id: SLUG, fee: { theta: 0.095 } },
      // Novig charges more once the game is live: that is the fee of a trade in play, and the one it charges until
      // the start is kept beside it
      novig: { id: "nv-1", fee: { theta: 0.06 }, feePre: { theta: 0.03 } },
      prophetx: { id: "17:219", fee: { theta: 0, gain: 0.02 } },
      cryptocom: { id: "NBA-00002-261109-M", fee: { theta: 0, flat: 2 } },
    },
  });
});

test("the record: a price change is a line at once, a size alone waits its turn, a book as it was is no line, and the reads are counted", () => {
  const dir = tmp("record");
  const rec = new PlayRecord(dir, undefined, { log: () => {} });
  rec.head(HEAD);
  rec.head(HEAD);
  rec.quote("kalshi", KEY, "away", q(T0, 4900, 50_000, 5100, 50_000));
  // the same book a second later: nothing to write
  rec.quote("kalshi", KEY, "away", q(T0 + 1000, 4900, 50_000, 5100, 50_000));
  // sizes alone inside two seconds: held, the later one in place of the earlier
  rec.quote("kalshi", KEY, "away", q(T0 + 1200, 4900, 40_000, 5100, 50_000));
  rec.quote("kalshi", KEY, "away", q(T0 + 1500, 4900, 30_000, 5100, 50_000));
  rec.flush(T0 + 1600);
  assert.deepEqual(linesOf(dir), [{ k: "g", v: 3, ...HEAD }, ["q", "k", "a", T0, 0, 4900, 50_000, 5100, 50_000]]);
  // two seconds after the line before it, the size that waited is written with the time it was read
  rec.flush(T0 + 2000);
  assert.deepEqual(linesOf(dir)[2], ["q", "k", "a", T0 + 1500, 0, 4900, 30_000, 5100, 50_000]);
  // a price change is written at once, with the venue's own stamp when it gives one
  rec.quote("kalshi", KEY, "away", q(T0 + 2100, 5000, 30_000, 5200, 50_000, T0 + 2090));
  // a size held and then back to what was written: nothing is owed
  rec.quote("kalshi", KEY, "away", q(T0 + 2200, 5000, 10_000, 5200, 50_000));
  rec.quote("kalshi", KEY, "away", q(T0 + 2300, 5000, 30_000, 5200, 50_000));
  rec.flush(T0 + 9000);
  assert.deepEqual(linesOf(dir).slice(3), [["q", "k", "a", T0 + 2100, T0 + 2090, 5000, 30_000, 5200, 50_000]]);

  // reads: one a second for ten seconds is one line; then a wait of seven seconds shows as the longest gap
  for (let i = 0; i <= 10; i += 1) rec.read("novig", KEY, T0 + i * 1000, 30 + i, "p");
  rec.read("novig", KEY, T0 + 17_000, 50, "p");
  rec.read("novig", KEY, T0 + 20_000, 60, "p");
  // the score: the clock alone is no line; a new play is
  const score = (ms: number, more: Partial<PlayScore> = {}): PlayScore => ({ ms, away: 0, home: 0, period: 1, clock: "12:00", status: "IN_PROGRESS", note: "", situation: "", ...more });
  rec.score(KEY, score(T0));
  rec.score(KEY, score(T0 + 5000, { clock: "11:55" }));
  rec.score(KEY, score(T0 + 10_000, { clock: "11:50", away: 2, note: "Mitchell makes two point shot" }));
  rec.trade(KEY, { venue: "kalshi", side: "home", ms: T0 + 2500, price: 5100, qty: 1200, buy: true });
  // a book no longer known: said, and the next reading is a line even when it is the book as it was
  rec.hole("kalshi", KEY, T0 + 12_000, "the connection closed");
  rec.quote("kalshi", KEY, "away", q(T0 + 12_500, 5000, 30_000, 5200, 50_000));
  rec.flush(T0 + 21_000);
  assert.deepEqual(linesOf(dir).slice(4), [
    // 11 reads, a second apart at the most, the middle round trip 35 ms
    ["k", "n", T0 + 10_000, 11, 1000, 35, "p"],
    ["k", "n", T0 + 20_000, 2, 7000, 60, "p"],
    ["s", T0, 0, 0, 1, "12:00", "IN_PROGRESS", "", ""],
    ["s", T0 + 10_000, 2, 0, 1, "11:50", "IN_PROGRESS", "Mitchell makes two point shot", ""],
    ["t", "k", "h", T0 + 2500, 5100, 1200, 1],
    ["h", "k", T0 + 12_000, "the connection closed"],
    ["q", "k", "a", T0 + 12_500, 0, 5000, 30_000, 5200, 50_000],
  ]);

  // a game let go: the size that was waiting and the reads not yet summed are written, not dropped
  rec.quote("kalshi", KEY, "away", q(T0 + 13_000, 5000, 20_000, 5200, 50_000));
  rec.read("novig", KEY, T0 + 21_000, 40, "p");
  rec.forget(KEY);
  rec.flush(T0 + 22_000);
  assert.deepEqual(linesOf(dir).slice(11), [["q", "k", "a", T0 + 13_000, 0, 5000, 20_000, 5200, 50_000], ["k", "n", T0 + 21_000, 1, 1000, 40, "p"]]);

  // read back: the same game, and a line cut short is counted and passed over
  appendFileSync(join(dir, "nba_CLE_CHA_2026-11-09.play.jsonl"), '["q","k","a",17\n');
  const [file] = listPlayFiles(dir);
  assert.deepEqual([file.name, file.gz], ["nba_CLE_CHA_2026-11-09", false]);
  const game = readPlayFile(file)!;
  assert.deepEqual(game.head, HEAD);
  assert.equal(game.quotes.kalshi!.away.length, 5);
  assert.deepEqual(game.quotes.kalshi!.away[2], q(T0 + 2100, 5000, 30_000, 5200, 50_000, T0 + 2090));
  assert.deepEqual(game.seen.novig, [
    { ms: T0 + 10_000, reads: 11, maxGapMs: 1000, rtMs: 35, how: "p" },
    { ms: T0 + 20_000, reads: 2, maxGapMs: 7000, rtMs: 60, how: "p" },
    { ms: T0 + 21_000, reads: 1, maxGapMs: 1000, rtMs: 40, how: "p" },
  ]);
  assert.deepEqual(game.trades, [{ venue: "kalshi", side: "home", ms: T0 + 2500, price: 5100, qty: 1200, buy: true }]);
  assert.deepEqual(game.holes, [{ venue: "kalshi", ms: T0 + 12_000, why: "the connection closed" }]);
  assert.deepEqual(game.scores.map((s) => [s.ms - T0, s.away, s.note]), [[0, 0, ""], [10_000, 2, "Mitchell makes two point shot"]]);
  assert.equal(game.unread, 1);
  assert.equal(parsePlay('{"k":"other"}\n["q","z","a",1,0,1,1,1,1]\nnot json\n').unread, 3);
});

test("the record's limits: a day's writing stops at its ceiling and starts again the next day, and a write the disk refuses is counted", () => {
  const dir = tmp("cap");
  const logs: string[] = [];
  const rec = new PlayRecord(dir, undefined, { maxMbADay: 1, log: (l) => logs.push(l) });
  rec.head(HEAD);
  // 30,000 trades of 33 bytes and a line break each: a little over 1 MB
  for (let i = 0; i < 30_000; i += 1) rec.trade(KEY, { venue: "kalshi", side: "away", ms: T0 + i, price: 5000, qty: 100, buy: true });
  rec.flush(T0 + 40_000);
  assert.equal(linesOf(dir).length, 30_001);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /the day's limit of 1 MB is reached; nothing more is recorded until the next UTC day \(SPORTS_PLAY_MAX_MB_A_DAY\)/);
  rec.trade(KEY, { venue: "kalshi", side: "away", ms: T0 + 50_000, price: 5000, qty: 100, buy: true });
  rec.flush(T0 + 51_000);
  assert.equal(linesOf(dir).length, 30_001);
  assert.deepEqual([rec.health().stoppedForTheDay, rec.health().linesNotWritten, rec.health().maxMbADay], [true, 1, 1]);
  // the next UTC day
  rec.trade(KEY, { venue: "kalshi", side: "away", ms: T0 + 86_400_000, price: 5000, qty: 100, buy: true });
  rec.flush(T0 + 86_400_000);
  assert.equal(linesOf(dir).length, 30_002);
  assert.equal(rec.health().stoppedForTheDay, undefined);

  // a disk that refuses: the lines are counted as lost, and the head is written again with the next that land
  const dir2 = tmp("guard");
  let ok = false;
  const refused = new PlayRecord(dir2, (_what, write) => (ok ? (write(), true) : false), { log: () => {} });
  refused.head(HEAD);
  refused.quote("novig", KEY, "home", q(T0, 4900, 100, 5100, 100));
  refused.flush(T0 + 1000);
  assert.equal(existsSync(join(dir2, "nba_CLE_CHA_2026-11-09.play.jsonl")), false);
  assert.equal(refused.health().linesNotWritten, 2);
  ok = true;
  refused.head(HEAD);
  refused.quote("novig", KEY, "home", q(T0 + 2000, 5000, 100, 5200, 100));
  refused.flush(T0 + 3000);
  assert.deepEqual(linesOf(dir2), [{ k: "g", v: 3, ...HEAD }, ["q", "n", "h", T0 + 2000, 0, 5000, 100, 5200, 100]]);
});

test("the hourly pass: a game that is over is gzipped and still reads the same, one being read is left, one past its days goes", async () => {
  const dir = tmp("maintain");
  const now = Date.parse("2026-12-01T12:00:00Z");
  const text = `${JSON.stringify({ k: "g", v: 1, ...HEAD })}\n${JSON.stringify(["q", "k", "a", T0, 0, 4900, 100, 5100, 100])}\n`;
  const put = (name: string, ageMs: number): string => {
    const path = join(dir, `${name}.play.jsonl`);
    writeFileSync(path, text);
    utimesSync(path, (now - ageMs) / 1000, (now - ageMs) / 1000);
    return path;
  };
  put("nba_CLE_CHA_2026-11-09", 2 * PLAY_CLOSED_AFTER_MS);
  put("nba_BOS_NYK_2026-11-30", 2 * PLAY_CLOSED_AFTER_MS);
  put("nba_LAL_DEN_2026-12-01", PLAY_CLOSED_AFTER_MS / 2);
  put("nba_OLD_OLD_2026-11-01", 15 * 86_400_000);
  const rec = new PlayRecord(dir, undefined, { log: () => {} });
  assert.deepEqual(await rec.maintain(now, new Set(["nba:BOS:NYK:2026-11-30"])), { removed: 1, gzipped: 1, kept: 0 });
  const files = listPlayFiles(dir);
  assert.deepEqual(
    files.map((f) => [f.name, f.gz]).sort(),
    [["nba_BOS_NYK_2026-11-30", false], ["nba_CLE_CHA_2026-11-09", true], ["nba_LAL_DEN_2026-12-01", false]],
  );
  const gz = files.find((f) => f.gz)!;
  assert.deepEqual(readPlayFile(gz), parsePlay(text));
  assert.match(String(rec.health().lastGzipped), /nba_CLE_CHA_2026-11-09/);
  // keepDays 0 keeps every file
  const keep = new PlayRecord(dir, undefined, { keepDays: 0, log: () => {} });
  put("nba_OLD_OLD_2026-11-01", 400 * 86_400_000);
  assert.equal((await keep.maintain(now, new Set(), 0)).removed, 0);
});

test("Kalshi without a key: every watched market's book in one read, an empty side as none, and a refusal slows the reads down", async () => {
  const asked: string[] = [];
  let refuse = false;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    asked.push(String(input));
    if (refuse) return json({ error: "too many requests" }, 429);
    return json({
      orderbooks: [
        // bids for Yes and bids for No, best last: the offer for Yes is a dollar less the best bid for No
        { ticker: TICKERS[0], orderbook_fp: { yes_dollars: [["0.4000", "300.00"], ["0.4100", "120.50"]], no_dollars: [["0.5500", "80.00"], ["0.5700", "40.00"]] } },
        { ticker: TICKERS[1], orderbook_fp: { yes_dollars: [["0.5600", "10.00"]], no_dollars: null } },
        { ticker: "KXNBAGAME-SOMETHING-ELSE", orderbook_fp: { yes_dollars: [["0.1000", "1.00"]], no_dollars: [] } },
      ],
    });
  }) as typeof fetch;
  const src = new KalshiPlay({ fetchImpl, everyMs: 1000 });
  const sink = catcher();
  // a game Kalshi does not list is not this source's to read
  src.watch([GAME, gameAt(T0, "nba:BOS:NYK:2026-11-09", [listing("novig", "nv-2", 0.03)])]);
  src.start(sink);
  await until("the first pass", () => src.health().passes === 1);
  src.stop();
  assert.equal(asked.length, 1);
  assert.match(asked[0], /\/markets\/orderbooks\?tickers=KXNBAGAME-26NOV09CLECHA-CLE&tickers=KXNBAGAME-26NOV09CLECHA-CHA$/);
  assert.deepEqual(sink.got, [
    ["q", "kalshi", KEY, "away", 0, 41, 120.5, 43, 40],
    ["k", "kalshi", KEY, "p"],
    ["q", "kalshi", KEY, "home", 0, 56, 10, 0, 0],
  ]);
  assert.deepEqual([src.health().games, src.health().everySec, src.health().booksPolled, src.health().stream], [1, 1, 2, "off: no Kalshi key (KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY_PEM)"]);
  // what is offered below the best price, from the book last read: a bid for No at 55 is an offer of Yes at 45.
  // A side with no offers is none, and a game not read is not known
  assert.deepEqual(src.asks(KEY, "away"), [{ askCents: 43, qty: 40 }, { askCents: 45, qty: 80 }]);
  assert.deepEqual([src.asks(KEY, "away", 1), src.asks(KEY, "home"), src.asks("nba:BOS:NYK:2026-11-09", "away")], [[{ askCents: 43, qty: 40 }], [], null]);
  // refused twice: the wait doubles each time; answered again: it halves back
  refuse = true;
  await src.once();
  await src.once();
  assert.deepEqual([src.health().everySec, src.health().slowedFromSec, src.health().failed], [4, 1, 2]);
  refuse = false;
  await src.once();
  await src.once();
  assert.deepEqual([src.health().everySec, src.health().slowedFromSec], [1, undefined]);
});

test("Kalshi with a key: the stream is the book and the trades, a line a second says it was being heard, and a dropped connection is a hole", async () => {
  const ed = generateKeyPairSync("ed25519");
  const key = streamKeyFromEnv({ KALSHI_API_KEY_ID: "key-1", KALSHI_PRIVATE_KEY_PEM: String(ed.privateKey.export({ type: "pkcs8", format: "pem" })) }).key as StreamKey;
  const sockets: any[] = [];
  const subscribed: string[][] = [];
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((r) => wss.on("listening", () => r()));
  let sid = 0;
  wss.on("connection", (ws: any) => {
    sockets.push(ws);
    ws.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw));
      if (m.cmd !== "subscribe") return;
      sid += 1;
      subscribed.push(m.params.market_tickers);
      ws.send(JSON.stringify({ id: m.id, type: "subscribed", msg: { channel: m.params.channels[0], sid } }));
    });
  });
  let polls = 0;
  const fetchImpl = (async () => {
    polls += 1;
    return json({ orderbooks: [] });
  }) as typeof fetch;
  const src = new KalshiPlay({ fetchImpl, key, log: () => {}, stream: { url: `ws://127.0.0.1:${(wss.address() as { port: number }).port}/trade-api/ws/v2`, backoffMs: [60_000] } });
  const sink = catcher();
  try {
    src.watch([GAME]);
    src.start(sink);
    await until("both subscriptions", () => subscribed.length === 2);
    assert.deepEqual(subscribed, [TICKERS, TICKERS]);
    const say = (m: object): void => sockets[0].send(JSON.stringify(m));
    say({ type: "orderbook_snapshot", sid: 1, seq: 1, msg: { market_ticker: TICKERS[0], yes_dollars_fp: [["0.4100", "120.00"]], no_dollars_fp: [["0.5700", "40.00"]] } });
    say({ type: "orderbook_delta", sid: 1, seq: 2, msg: { market_ticker: TICKERS[0], price_dollars: "0.4200", delta_fp: "25.00", side: "yes", ts_ms: T0 + 500 } });
    // a change stamped on a whole second is written with the time its message was sent; a snapshot has only that
    say({ type: "orderbook_delta", sid: 1, seq: 3, sending_ts_ms: T0 + 1_004, msg: { market_ticker: TICKERS[0], price_dollars: "0.4200", delta_fp: "5.00", side: "yes", ts_ms: T0 + 1_000 } });
    say({ type: "orderbook_snapshot", sid: 1, seq: 4, sending_ts_ms: T0 + 1_250, msg: { market_ticker: TICKERS[0], yes_dollars_fp: [["0.4200", "31.00"]], no_dollars_fp: [["0.5700", "40.00"]] } });
    say({ type: "trade", sid: 2, seq: 1, msg: { market_ticker: TICKERS[1], yes_price_dollars: "0.5800", no_price_dollars: "0.4200", count_fp: "12.00", taker_side: "yes", ts_ms: T0 + 700 } });
    await until("the trade", () => sink.got.some((g) => g[0] === "t"));
    const marks = sink.got.filter((g) => g[0] !== "k");
    assert.deepEqual(marks.slice(1), [
      // Kalshi's own time rides beside the time it arrived here
      ["q", "kalshi", KEY, "away", T0 + 500, 42, 25, 43, 40],
      ["q", "kalshi", KEY, "away", T0 + 1_004, 42, 30, 43, 40],
      ["q", "kalshi", KEY, "away", T0 + 1_250, 42, 31, 43, 40],
      // the order that took the price bought the home club at 58 cents
      ["t", "kalshi", KEY, "home", T0 + 700, 58, 12, true],
    ]);
    // the offers below the best price are the stream's book as it stands
    say({ type: "orderbook_delta", sid: 1, seq: 5, msg: { market_ticker: TICKERS[0], price_dollars: "0.5500", delta_fp: "75.00", side: "no", ts_ms: T0 + 1_300 } });
    await until("the deeper offer", () => (src.asks(KEY, "away") ?? []).length === 2);
    assert.deepEqual(src.asks(KEY, "away"), [{ askCents: 43, qty: 40 }, { askCents: 45, qty: 75 }]);
    // the snapshot came with no time of Kalshi's: none is written for it, and this machine's is not put in its place
    assert.deepEqual(marks[0], ["q", "kalshi", KEY, "away", 0, 41, 120, 43, 40]);
    // while the stream is up the books are not polled as well
    const before = polls;
    await src.once();
    assert.equal(polls, before);
    await until("a second of the stream heard", () => sink.got.some((g) => g[0] === "k" && g[3] === "s"), 2500);
    const health = src.health() as { feed: string; stream: { connected: boolean; watching: number; snapshots: number; trades: number }; streamEvents: number };
    assert.deepEqual([health.stream.connected, health.stream.watching, health.stream.snapshots, health.stream.trades, health.streamEvents], [true, 2, 2, 1, 5]);
    assert.match(health.feed, /^Kalshi's stream; its public books every 1s while the stream is down$/);
    // after a pause of the recorder a quiet book would stay unknown until it next changed: each book the stream holds is written as it stands, with no time of Kalshi's own
    assert.equal(src.streaming, true);
    const at = sink.got.length;
    src.resend();
    assert.deepEqual(sink.got.slice(at), [["q", "kalshi", KEY, "away", 0, 42, 31, 43, 40]]);
    // the connection drops: the book is not known from here
    sockets[0].terminate();
    await until("the hole", () => sink.got.some((g) => g[0] === "h"));
    assert.deepEqual(sink.got.find((g) => g[0] === "h")!.slice(0, 3), ["h", "kalshi", KEY]);
    // a stream that is down is not one being heard, and has no book to write again
    const down = sink.got.length;
    src.resend();
    assert.deepEqual([src.streaming, sink.got.length], [false, down]);
    // and the books are polled until it is back
    await src.once();
    assert.equal(polls, before + 1);
  } finally {
    src.stop();
    for (const ws of sockets) ws.terminate();
    await new Promise<void>((r) => wss.close(() => r()));
  }
});

test("Polymarket US: the 30-second copy unless the live read is switched on, and the venue's own time kept", async () => {
  const asked: string[] = [];
  const market = { slug: SLUG, sportsMarketType: "nba_full_game_winner", feeCoefficient: 0.095, gameStartTime: GAME.startsAt, marketSides: [{ long: true, team: { abbreviation: "cle" }, description: "Cavaliers" }, { long: false, team: { abbreviation: "cha" }, description: "Hornets" }] };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    asked.push(`${url.pathname}${url.search}`);
    if (url.pathname === "/v1/events") return json({ events: [{ startTime: GAME.startsAt, markets: [market] }] });
    if (url.pathname.endsWith("/book")) return json({ marketData: { bids: [{ px: { value: "0.24" }, qty: "100" }], offers: [{ px: { value: "0.26" }, qty: "200" }], transactTime: "2026-11-10T00:31:00.250Z" } });
    return json({}, 404);
  }) as typeof fetch;
  let now = T0 + 60_000;
  const plain = new PolyUsPlay({ fetchImpl, now: () => now });
  const sink = catcher();
  plain.watch([GAME]);
  plain.start(sink);
  await until("the first pass", () => plain.health().passes === 1);
  plain.stop();
  assert.deepEqual(sink.got, [
    ["q", "polymarket_us", KEY, "away", T0 + 60_250, 24, 100, 26, 200],
    // the home club is a dollar less the away club, sizes carried across
    ["q", "polymarket_us", KEY, "home", T0 + 60_250, 74, 200, 76, 100],
    ["k", "polymarket_us", KEY, "p"],
  ]);
  assert.equal(asked[asked.length - 1], `/v1/markets/${SLUG}/book`);
  assert.equal(plain.health().everySec, 30);
  assert.match(String(plain.health().feed), /a copy up to 30s old, every 30s: too seldom to time anything in play/);
  // the market is found once, the book read each pass
  now += 30_000;
  await plain.once();
  assert.equal(asked.filter((a) => a.startsWith("/v1/events")).length, 1);
  assert.equal(asked.filter((a) => a.endsWith("/book")).length, 2);

  // switched on: read that often, with a query that is new each time
  asked.length = 0;
  const fresh = new PolyUsPlay({ fetchImpl, now: () => now, freshMs: 2000 });
  fresh.watch([GAME]);
  fresh.start(catcher());
  await until("the first pass", () => fresh.health().passes === 1);
  fresh.stop();
  assert.equal(asked[asked.length - 1], `/v1/markets/${SLUG}/book?t=${now}`);
  assert.equal(fresh.health().everySec, 2);
  assert.match(String(fresh.health().feed), /as it stands, every 2s \(SPORTS_PLAY_POLY_FRESH_SEC\)/);
});

test("the score: the scoreboard's row for a game by both clubs, written as it reads, and a game that is over told once", async () => {
  const board = (state: "in" | "post", away: string, home: string, more: object = {}) => ({
    events: [
      {
        date: "2026-11-10T00:30Z",
        competitions: [
          {
            competitors: [
              { id: "30", homeAway: "home", score: home, team: { id: "30", displayName: "Charlotte Hornets" } },
              { id: "5", homeAway: "away", score: away, team: { id: "5", displayName: "Cleveland Cavaliers" } },
            ],
            status: { period: 4, displayClock: "1:10", type: { name: state === "in" ? "STATUS_IN_PROGRESS" : "STATUS_FINAL", state } },
            ...more,
          },
        ],
      },
      // another game the same night, and a row that is not a game of two clubs
      { date: "2026-11-10T01:00Z", competitions: [{ competitors: [{ homeAway: "home", score: "50", team: { id: "2", displayName: "Boston Celtics" } }, { homeAway: "away", score: "48", team: { id: "18", displayName: "New York Knicks" } }], status: { period: 2, displayClock: "3:00", type: { name: "STATUS_IN_PROGRESS", state: "in" } } }] },
      { date: "2026-11-10T02:00Z", competitions: [{ competitors: [{ homeAway: "home", team: { displayName: "All Stars" } }] }] },
    ],
  });
  const rows = scoreRowsOf(board("in", "101", "99", { situation: { lastPlay: { text: "Donovan Mitchell makes 26-foot three point jumper" } } }), T0 + 7_200_000);
  assert.equal(rows.length, 2);
  assert.deepEqual(scoreRowFor(GAME, rows, NBA)!.score, { ms: T0 + 7_200_000, away: 101, home: 99, period: 4, clock: "1:10", status: "IN_PROGRESS", note: "Donovan Mitchell makes 26-foot three point jumper", situation: "" });
  assert.equal(scoreRowFor(GAME, rows, NBA)!.final, false);
  // the same clubs a week later are not this game
  assert.equal(scoreRowFor(gameAt(T0 + 7 * 86_400_000), rows, NBA), null);
  // football: who has the ball, the down, the distance and the yard line
  const nfl = scoreRowsOf({ events: [{ date: "2026-12-11T01:15Z", competitions: [{ competitors: [{ id: "17", homeAway: "home", score: "9", team: { id: "17", displayName: "New England Patriots" } }, { id: "16", homeAway: "away", score: "10", team: { id: "16", displayName: "Minnesota Vikings" } }], status: { period: 4, displayClock: "1:10", type: { name: "STATUS_IN_PROGRESS", state: "in" } }, situation: { down: 2, distance: 7, yardLine: 35, possession: "16", lastPlay: { text: "pass short right" } } }] }] }, 5);
  assert.equal(nfl[0].score.situation, "a 2&7 @35");

  const asked: string[] = [];
  let state: "in" | "post" = "in";
  const fetchImpl = (async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return json(board(state, state === "in" ? "101" : "104", "99"));
  }) as typeof fetch;
  const finals: string[] = [];
  const feed = new ScoreFeed({ fetchImpl, host: "https://scores.test/", now: () => T0 + 7_200_000, onFinal: (key) => finals.push(key) });
  const sink = catcher();
  feed.watch([GAME]);
  feed.start(sink);
  await until("the first pass", () => feed.health().passes === 1);
  feed.stop();
  // one read a league and day, the ET date of the game's key
  assert.deepEqual(asked, ["https://scores.test/apis/site/v2/sports/basketball/nba/scoreboard?dates=20261109&limit=100"]);
  assert.deepEqual(sink.got, [["s", KEY, 101, 99, 4, "1:10", "IN_PROGRESS", "", ""]]);
  assert.equal(feed.health().gamesFound, 1);
  state = "post";
  await feed.once();
  await feed.once();
  assert.deepEqual(sink.got[1], ["s", KEY, 104, 99, 4, "1:10", "FINAL", "", ""]);
  assert.deepEqual(finals, [KEY]);
});

/** A source that reads nothing: it remembers the games it was given and the sink it was started with. */
function handSource(what: Venue | "scores" = "novig"): PlaySource & { games: string[]; sink: PlaySink | null; stopped: boolean } {
  const self = {
    what,
    games: [] as string[],
    sink: null as PlaySink | null,
    stopped: false,
    watch(games: Game[]) {
      self.games = games.map((g) => g.key);
    },
    start(sink: PlaySink) {
      self.sink = sink;
    },
    stop() {
      self.stopped = true;
    },
    health: () => ({ feed: "by hand" }),
  };
  return self;
}

test("the recorder: a game is read from ten minutes before its start until the scoreboard has had it as over for three minutes", () => {
  const dir = tmp("recorder");
  const src = handSource();
  const rec = new PlayRecorder({ dir, log: () => {}, sources: [src] });
  const later = gameAt(T0 + 3 * 3_600_000, "nba:BOS:NYK:2026-11-09");
  // a start that is only a date (Kalshi alone lists it) is not a time anyone can read from
  const dateOnly: Game = { ...gameAt(T0, "nba:LAL:DEN:2026-11-09"), startSource: "date_only" };
  const board = [GAME, later, dateOnly];
  rec.watch(board, T0 - PLAY_LEAD_MS - 1);
  assert.deepEqual(src.games, []);
  rec.watch(board, T0 - PLAY_LEAD_MS);
  assert.deepEqual(src.games, [KEY]);
  assert.deepEqual([rec.watching(KEY), rec.watchingFile("nba_CLE_CHA_2026-11-09"), rec.watching(later.key)], [true, true, false]);
  rec.start();
  const sink = src.sink!;
  const two = (bid: number, ask: number, qty = 500): SideQuote => ({ bidCents: bid, askCents: ask, bidQty: qty, askQty: qty });
  sink.quote("novig", KEY, "away", T0, 0, two(48.5, 51));
  // an offer at a dollar is no offer; a game not being read is not written
  sink.quote("novig", KEY, "home", T0, 0, { bidCents: 49, bidQty: 10, askCents: 100, askQty: 10 });
  sink.quote("novig", later.key, "away", T0, 0, two(30, 31));
  sink.read("novig", KEY, T0, 40, "p");
  sink.trade("kalshi", KEY, "away", T0 + 5, 51, 12.5, true);
  sink.score(KEY, { ms: T0 + 10, away: 0, home: 0, period: 1, clock: "12:00", status: "IN_PROGRESS", note: "", situation: "" });
  // Crypto.com's book comes from the poll the collector already runs
  rec.tick("cryptocom", KEY, "away", { symbol: "x", t: T0 + 20, bid: 4700, bidQty: 30_000, ask: 5000, askQty: 20_000 });
  rec.tick("cryptocom", later.key, "away", { symbol: "y", t: T0 + 20, bid: 1, bidQty: 1, ask: 2, askQty: 1 });
  rec.record.flush(T0 + 1000);
  assert.deepEqual(linesOf(dir), [
    { k: "g", v: 3, ...HEAD },
    ["q", "n", "a", T0, 0, 4850, 50_000, 5100, 50_000],
    ["q", "n", "h", T0, 0, 4900, 1000, 0, 0],
    ["t", "k", "a", T0 + 5, 5100, 1250, 1],
    ["s", T0 + 10, 0, 0, 1, "12:00", "IN_PROGRESS", "", ""],
    ["q", "c", "a", T0 + 20, 0, 4700, 30_000, 5000, 20_000],
  ]);
  assert.equal(existsSync(join(dir, "nba_BOS_NYK_2026-11-09.play.jsonl")), false);

  // over on the scoreboard: read three minutes more, then let go, and not taken up again while it is on the board
  const over = T0 + 2.5 * 3_600_000;
  rec.final(KEY, over);
  rec.watch(board, over + PLAY_AFTER_FINAL_MS);
  assert.deepEqual(src.games, [KEY]);
  rec.watch(board, over + PLAY_AFTER_FINAL_MS + 1);
  assert.deepEqual(src.games, []);
  assert.equal(rec.watching(KEY), false);
  rec.watch(board, T0 + 3 * 3_600_000 - PLAY_LEAD_MS);
  assert.deepEqual(src.games, [later.key]);
  // what was counted of the game let go is in its file
  rec.record.flush(over + PLAY_AFTER_FINAL_MS + 2);
  assert.deepEqual(linesOf(dir).slice(6), [["k", "n", T0, 1, 0, 40, "p"], ["k", "c", T0 + 20, 1, 0, 0, "p"]]);
  // a game the scoreboard never calls over is let go six hours after its start
  rec.watch([later], T0 + 9 * 3_600_000 + 1);
  assert.deepEqual(src.games, []);
  const health = rec.health() as { gamesBeingRead: number; files: number; feeds: Record<string, unknown> };
  assert.deepEqual([health.gamesBeingRead, health.files, Object.keys(health.feeds)], [0, 2, ["novig", "reference"]]);
  // the sportsbooks' prices are off with no key, and the health says so in words
  assert.equal(health.feeds.reference, "off: no OPTIC_ODDS_KEY is set");
  rec.stop();
  assert.equal(src.stopped, true);
});

/**
 * One game for the replay, away club's price in cents (the home club is a dollar less it), 500
 * contracts at every price. Three venues are read every second: Kalshi by stream at 7% of
 * p(1-p), Novig by poll at 6%, ProphetX by poll at no fee. Polymarket US is read every 30
 * seconds. Seconds from the start of the record:
 *
 *     0.0  every venue 49 / 51
 *    60.0  Kalshi   55 / 57
 *    60.6  ProphetX 55 / 57
 *    62.5  Novig    55 / 57
 *    75.0  the scoreboard shows Cleveland's basket
 *   190.0  Kalshi's size changes (so the record runs past every mark)
 */
function replayGame(): string {
  const S = 1000;
  const QTY = 50_000;
  const head: PlayHead = { ...HEAD, venues: { kalshi: { id: "k", fee: { theta: 0.07 } }, novig: { id: "n", fee: { theta: 0.06 } }, prophetx: { id: "x", fee: { theta: 0 } }, polymarket_us: { id: "p", fee: { theta: 0.095 } } } };
  const lines: unknown[] = [{ k: "g", v: 1, ...head }];
  const both = (v: string, sec: number, bid: number, ask: number, qty = QTY): void => {
    lines.push(["q", v, "a", T0 + sec * S, 0, bid * 100, qty, ask * 100, qty]);
    lines.push(["q", v, "h", T0 + sec * S, 0, (100 - ask) * 100, qty, (100 - bid) * 100, qty]);
  };
  for (const v of ["k", "n", "x", "p"]) both(v, 0, 49, 51);
  both("k", 60, 55, 57);
  both("x", 60.6, 55, 57);
  both("n", 62.5, 55, 57);
  both("k", 190, 55, 57, 40_000);
  for (let sec = 10; sec <= 200; sec += 10) {
    lines.push(["k", "k", T0 + sec * S, 10, 1000, 0, "s"]);
    lines.push(["k", "n", T0 + sec * S, 10, 1000, 40, "p"]);
    lines.push(["k", "x", T0 + sec * S, 10, 1000, 35, "p"]);
  }
  for (let sec = 30; sec <= 200; sec += 30) lines.push(["k", "p", T0 + sec * S, 1, 30_000, 30, "p"]);
  lines.push(["s", T0, 0, 0, 1, "12:00", "IN_PROGRESS", "", ""]);
  lines.push(["s", T0 + 75 * S, 2, 0, 1, "11:01", "IN_PROGRESS", "Mitchell makes driving layup", ""]);
  return `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
}

test("the replay: who moved first and by how much more than a read gap, how long each gap lived, and what each stale price was worth at each delay", () => {
  const parts = analysePlay(parsePlay(replayGame()));
  const at = (sec: number): number => T0 + sec * 1000;

  // ---- what was read, and how finely ----
  assert.deepEqual(parts.coverage, [
    { venue: "kalshi", how: "stream", quotes: 6, trades: 0, readGapMs: 0, usedShare: 1 },
    // read every 30 seconds: in the table, and out of every timed figure
    { venue: "polymarket_us", how: "poll", quotes: 2, trades: 0, readGapMs: 30_000, usedShare: 0, leftOut: "read every 30s at best, too seldom to time anything in play" },
    { venue: "novig", how: "poll", quotes: 4, trades: 0, readGapMs: 1000, usedShare: 1 },
    { venue: "prophetx", how: "poll", quotes: 4, trades: 0, readGapMs: 1000, usedShare: 1 },
    { venue: "cryptocom", how: "none", quotes: 0, trades: 0, readGapMs: 0, usedShare: 0, leftOut: "not read for this game" },
  ]);
  assert.deepEqual([parts.label, parts.fromMs, parts.toMs, parts.scoreChanges, parts.lastScore], ["Cleveland Cavaliers at Charlotte Hornets", T0, at(190), 1, { away: 2, home: 0, status: "IN_PROGRESS" }]);

  // ---- the jump ----
  // the middle of the three middles goes from 50 to 56 when the second venue moves (60.6 s); each
  // venue is timed at its first reading past halfway (53): Kalshi 60.0, ProphetX 60.6, Novig 62.5.
  // The scoreboard showed the basket at 75.0: 15 seconds after the first price moved.
  assert.deepEqual(parts.jumps, [
    {
      key: KEY,
      ms: at(60),
      fromCents: 50,
      toCents: 56,
      order: [
        { venue: "kalshi", ms: at(60), readGapMs: 0 },
        { venue: "prophetx", ms: at(60.6), readGapMs: 1000 },
        { venue: "novig", ms: at(62.5), readGapMs: 1000 },
      ],
      score: { away: 2, home: 0, note: "Mitchell makes driving layup", boardLagMs: 15_000 },
    },
  ]);

  // ---- the gaps: away bought on one venue and home on another for under a dollar after fees ----
  // Fees up to a hundredth of a cent: Novig at 51 is 6% x .51 x .49 = 1.4994 -> 1.50; Kalshi at 45
  // is 7% x .45 x .55 = 1.7325 -> 1.74; ProphetX none.
  //   Novig away 51 + 1.50, Kalshi home 45 + 1.74 = 99.24: 0.76 from 60.0 until Novig moves, 2.5 s
  //   ProphetX away 51,     Kalshi home 45 + 1.74 = 97.74: 2.26 from 60.0 until ProphetX moves, 0.6 s
  //   Novig away 51 + 1.50, ProphetX home 45      = 97.50: 2.50 from 60.6 until Novig moves, 1.9 s
  // After its stale leg has moved to 57 (Novig's fee there 6% x .57 x .43 = 1.4706 -> 1.48):
  //   57 + 1.48 + 46.74 = 105.22 (-5.22); 57 + 46.74 = 103.74 (-3.74); 57 + 1.48 + 45 = 103.48 (-3.48)
  // Each of these has a venue read once a second. The two that lasted longer than a second were
  // read again and still there: they stood, and are known from the start (delays 0, 0.25, 1, 2
  // and 5 s). The 0.6 s one was seen in one reading: what an order under a second late would
  // have found is not known; a second late its stale leg had been read again and had moved.
  const lock = (away: Venue, home: Venue) => parts.locks.find((l) => l.away === away && l.home === home)!;
  assert.equal(parts.locks.length, 3);
  assert.deepEqual(lock("novig", "kalshi"), { key: KEY, away: "novig", home: "kalshi", openMs: at(60), lifeMs: 2500, openEnded: false, edge: 76, peak: 76, qty: 50_000, needMs: 1000, stood: true, after: [{ edge: 76, qty: 50_000 }, { edge: 76, qty: 50_000 }, { edge: 76, qty: 50_000 }, { edge: 76, qty: 50_000 }, { edge: -522, qty: 50_000 }] });
  assert.deepEqual(lock("prophetx", "kalshi"), { key: KEY, away: "prophetx", home: "kalshi", openMs: at(60), lifeMs: 600, openEnded: false, edge: 226, peak: 226, qty: 50_000, needMs: 1000, stood: false, after: [null, null, { edge: -374, qty: 50_000 }, { edge: -374, qty: 50_000 }, { edge: -374, qty: 50_000 }] });
  assert.deepEqual(lock("novig", "prophetx"), { key: KEY, away: "novig", home: "prophetx", openMs: at(60.6), lifeMs: 1900, openEnded: false, edge: 250, peak: 250, qty: 50_000, needMs: 1000, stood: true, after: [{ edge: 250, qty: 50_000 }, { edge: 250, qty: 50_000 }, { edge: 250, qty: 50_000 }, { edge: -348, qty: 50_000 }, { edge: -348, qty: 50_000 }] });

  // ---- the signals: an offer a cent or more under the middle of the other two venues, after its fee ----
  //   60.0  ProphetX away 51 against the middle of Kalshi 56 and Novig 50 (53): 2.00 under
  //   60.0  Kalshi home 45 + 1.74 = 46.74 against Novig 50 and ProphetX 50 (50): 3.26 under
  //   60.6  Novig away 51 + 1.50 = 52.50 against Kalshi 56 and ProphetX 56 (56): 3.50 under
  //   60.6  ProphetX home 45 against Kalshi 44 and Novig 50 (47): 2.00 under
  // Kalshi's is the venue that had moved, not a stale price: the marks below say so.
  const signal = (venue: Venue, side: Side) => parts.signals.find((s) => s.venue === venue && s.side === side)!;
  // each with its venue's read gap and how long it went on. Two are stale prices: the venue's
  // offer stayed at 51 while the others went up. Two are the venue itself moving: its own offer
  // for the home club came down from 51 to 45 into the signal.
  assert.deepEqual(parts.signals.map((s) => [s.venue, s.side, s.kind, s.ms - T0, s.ask, s.cost, s.fair, s.edge, s.askQty, s.needMs, s.lifeMs]), [
    ["kalshi", "home", "moved", 60_000, 4500, 4674, 5000, 326, 50_000, 0, 600],
    ["prophetx", "away", "stale", 60_000, 5100, 5100, 5300, 200, 50_000, 1000, 600],
    ["novig", "away", "stale", 60_600, 5100, 5250, 5600, 350, 50_000, 1000, 1900],
    ["prophetx", "home", "moved", 60_600, 4500, 4500, 4700, 200, 50_000, 1000, 1900],
  ]);
  // ProphetX away at 51 went on for 0.6 s and ProphetX is read once a second: whether an order
  // under a second late was filled is not known. A second late it had been read again: gone.
  assert.deepEqual(signal("prophetx", "away").fills, ["unknown", "unknown", "gone", "gone", "gone"]);
  // Novig away at 51 + 1.50: read again and still there until 62.5, so an order up to a second
  // late is filled and one two seconds late is not. Against the middle (56): +3.50. Against
  // Novig's own bid: 49 less its fee (1.50) while it is stale, -5.00; 55 less its fee (6% x .55 x
  // .45 = 1.485 -> 1.49) after, +1.01.
  assert.deepEqual(signal("novig", "away").fills, [
    { cost: 5250, qty: 50_000, toFair: [350, 350, 350], toExit: [-500, 101, 101] },
    { cost: 5250, qty: 50_000, toFair: [350, 350, 350], toExit: [-500, 101, 101] },
    { cost: 5250, qty: 50_000, toFair: [350, 350, 350], toExit: [101, 101, 101] },
    "gone",
    "gone",
  ]);
  // Kalshi home at 46.74 all in: always there, and worth 44 a second later (-2.74); its own bid
  // is 43 less 7% x .43 x .57 = 1.7157 -> 1.72, so -5.46 to leave.
  for (const fill of signal("kalshi", "home").fills) assert.deepEqual(fill, { cost: 4674, qty: 50_000, toFair: [-274, -274, -274], toExit: [-546, -546, -546] });
  // ProphetX home at 45: worth 44 a second later (-1.00), its own bid 43 (-2.00)
  for (const fill of signal("prophetx", "home").fills) assert.deepEqual(fill, { cost: 4500, qty: 50_000, toFair: [-100, -100, -100], toExit: [-200, -200, -200] });

  // ---- added up ----
  const sum = summarisePlay([parts]);
  assert.deepEqual(sum.jumps, {
    count: 1,
    withScore: 1,
    boardBehindSec: 15,
    byVenue: [
      // first to be seen moving, but not ahead of ProphetX by more than ProphetX's one-second read gap
      { venue: "kalshi", made: 1, firstSeen: 1, firstClear: 0, behindFirstMs: null },
      { venue: "novig", made: 1, firstSeen: 0, firstClear: 0, behindFirstMs: 2500 },
      { venue: "prophetx", made: 1, firstSeen: 0, firstClear: 0, behindFirstMs: 600 },
    ],
    pairs: [
      // Novig was seen 2.5 s after Kalshi and is read every second: Kalshi first. ProphetX 0.6 s after: too close.
      { a: "kalshi", b: "novig", both: 1, aFirst: 1, bFirst: 0, tooClose: 0, bBehindAMs: 2500 },
      { a: "kalshi", b: "prophetx", both: 1, aFirst: 0, bFirst: 0, tooClose: 1, bBehindAMs: 600 },
      // ProphetX 1.9 s before Novig, more than Novig's read gap: ProphetX first
      { a: "novig", b: "prophetx", both: 1, aFirst: 0, bFirst: 1, tooClose: 0, bBehindAMs: -1900 },
    ],
  });
  assert.deepEqual(sum.locks, {
    count: 3,
    // the two that outlasted a read of both venues; the 0.6 s one was seen once and is in no dollar figure
    stood: 2,
    seenOnce: 1,
    lifeMs: { median: 2200, p90: 2500 },
    // (0.76 + 2.50) cents x 500 contracts
    atBookUsd: 16.3,
    byDelay: [
      // the two that stood, 100 contracts sent to each: 3.26 cents x 100
      { delayMs: 0, known: 2, stillThere: 2, sentAnywayUsd: 3.26, stillThereAtBookUsd: 16.3 },
      { delayMs: 250, known: 2, stillThere: 2, sentAnywayUsd: 3.26, stillThereAtBookUsd: 16.3 },
      // a second late all three are known and ProphetX's has gone: (0.76 - 3.74 + 2.50) x 100 sent anyway
      { delayMs: 1000, known: 3, stillThere: 2, sentAnywayUsd: -0.48, stillThereAtBookUsd: 16.3 },
      // two seconds late only Novig against Kalshi is left: (0.76 - 3.74 - 3.48) x 100; 0.76 x 500 still there
      { delayMs: 2000, known: 3, stillThere: 1, sentAnywayUsd: -6.46, stillThereAtBookUsd: 3.8 },
      // five seconds late nothing is left: (-5.22 - 3.74 - 3.48) x 100
      { delayMs: 5000, known: 3, stillThere: 0, sentAnywayUsd: -12.44, stillThereAtBookUsd: 0 },
    ],
    byPair: [
      { away: "novig", home: "prophetx", count: 1, stood: 1, medianLifeMs: 1900, atBookUsd: 12.5 },
      { away: "novig", home: "kalshi", count: 1, stood: 1, medianLifeMs: 2500, atBookUsd: 3.8 },
      { away: "prophetx", home: "kalshi", count: 1, stood: 0, medianLifeMs: null, atBookUsd: 0 },
    ],
  });
  assert.equal(sum.signals.count, 4);
  // the two stale prices. Novig's is known from the start and filled up to a second late:
  // +3.50 against the middle; to leave on Novig's own bid -5.00 while it is stale, +1.01 after.
  // ProphetX's is not known under a second and gone by one.
  assert.deepEqual(sum.signals.stale, {
    count: 2,
    byDelay: [
      { delayMs: 0, known: 1, filled: 1, toFairCents: [3.5, 3.5, 3.5], toExitCents: [-5, 1.01, 1.01], aheadShare: 1, usd: 3.5 },
      { delayMs: 250, known: 1, filled: 1, toFairCents: [3.5, 3.5, 3.5], toExitCents: [-5, 1.01, 1.01], aheadShare: 1, usd: 3.5 },
      { delayMs: 1000, known: 2, filled: 1, toFairCents: [3.5, 3.5, 3.5], toExitCents: [1.01, 1.01, 1.01], aheadShare: 1, usd: 3.5 },
      // two seconds late both are gone
      { delayMs: 2000, known: 2, filled: 0, toFairCents: [null, null, null], toExitCents: [null, null, null], aheadShare: null, usd: 0 },
      { delayMs: 5000, known: 2, filled: 0, toFairCents: [null, null, null], toExitCents: [null, null, null], aheadShare: null, usd: 0 },
    ],
    // each venue at the shortest delay its read gap can speak for: the polls a second late
    byVenue: [
      { venue: "novig", count: 1, atDelayMs: 1000, filled: 1, toFairCents: 3.5 },
      { venue: "prophetx", count: 1, atDelayMs: 1000, filled: 0, toFairCents: null },
    ],
  });
  // the two that were the venue moving: always there to be bought, and a loss: (-2.74 - 1.00) / 2
  // against the middle, (-5.46 - 2.00) / 2 to leave
  const lost = { known: 2, filled: 2, toFairCents: [-1.87, -1.87, -1.87], toExitCents: [-3.73, -3.73, -3.73], aheadShare: 0, usd: -3.74 };
  assert.deepEqual(sum.signals.moved, {
    count: 2,
    byDelay: [0, 250, 1000, 2000, 5000].map((delayMs) => ({ delayMs, ...lost })),
    // Kalshi's stream speaks at once
    byVenue: [
      { venue: "kalshi", count: 1, atDelayMs: 0, filled: 1, toFairCents: -2.74 },
      { venue: "prophetx", count: 1, atDelayMs: 1000, filled: 1, toFairCents: -1 },
    ],
  });

  // ---- the same game for a reader, in cents ----
  const view = playView(parts) as { jumps: Array<{ order: unknown[]; scoreboardBehindSec: number }>; locks: Array<Record<string, unknown>>; signals: Array<Record<string, unknown>> };
  assert.deepEqual(view.jumps[0].order, [{ venue: "kalshi", afterFirstMs: 0, readGapMs: 0 }, { venue: "prophetx", afterFirstMs: 600, readGapMs: 1000 }, { venue: "novig", afterFirstMs: 2500, readGapMs: 1000 }]);
  assert.equal(view.jumps[0].scoreboardBehindSec, 15);
  assert.deepEqual([view.locks[0].buyAwayOn, view.locks[0].buyHomeOn, view.locks[0].edgeCents, view.locks[0].contracts, view.locks[0].lifeMs, view.locks[0].stood, view.locks[0].readGapMs], ["novig", "prophetx", 2.5, 500, 1900, true, 1000]);
  // the one seen once is last, with what is not known left empty
  assert.deepEqual([view.locks[2].buyAwayOn, view.locks[2].stood, (view.locks[2].after as Array<{ edgeCents: number | null }>).map((a) => a.edgeCents)], ["prophetx", false, [null, null, -3.74, -3.74, -3.74]]);
  // the stale prices first
  assert.deepEqual([view.signals[0].venue, view.signals[0].side, view.signals[0].kind, view.signals[0].askCents, view.signals[0].costCents, view.signals[0].othersMiddleCents, view.signals[0].underCents], ["novig", "away", "stale", 51, 52.5, 56, 3.5]);
  assert.deepEqual(view.signals.map((s) => s.kind), ["stale", "stale", "moved", "moved"]);
  const away = (view.signals as Array<{ venue: string; side: string; fills: Array<{ filled: boolean | null }> }>).find((s) => s.venue === "prophetx" && s.side === "away")!;
  assert.deepEqual(away.fills.map((f) => f.filled), [null, null, false, false, false]);

  // ---- the rules a request may change ----
  // a gap must be worth a cent: the 0.76 one is no longer counted
  assert.equal(analysePlay(parsePlay(replayGame()), playRulesFrom((n) => (n === "edge" ? "1" : null))).locks.length, 2);
  // a jump must be 7 cents: this one was 6
  assert.equal(analysePlay(parsePlay(replayGame()), playRulesFrom((n) => (n === "jump" ? "7" : null))).jumps.length, 0);
  assert.deepEqual(playRulesFrom(() => null), PLAY_RULES);
  assert.throws(() => playRulesFrom((n) => (n === "size" ? "0" : null)), /size must be a number from 1 to 100000; it was "0"\./);
  assert.throws(() => playRulesFrom((n) => (n === "jump" ? "abc" : null)), /jump must be a number from 0\.5 to 50/);
});

test("the replay leaves out what it cannot stand behind: a stretch a venue was not read, a book that dropped, and a price that came back", () => {
  const S = 1000;
  const QTY = 50_000;
  const head: PlayHead = { ...HEAD, venues: { kalshi: { id: "k", fee: { theta: 0 } }, novig: { id: "n", fee: { theta: 0 } }, prophetx: { id: "x", fee: { theta: 0 } } } };
  const build = (more: unknown[], seen: (v: string, sec: number) => boolean = () => true): string => {
    const lines: unknown[] = [{ k: "g", v: 1, ...head }];
    const both = (v: string, sec: number, bid: number, ask: number): void => {
      lines.push(["q", v, "a", T0 + sec * S, 0, bid * 100, QTY, ask * 100, QTY]);
      lines.push(["q", v, "h", T0 + sec * S, 0, (100 - ask) * 100, QTY, (100 - bid) * 100, QTY]);
    };
    for (const v of ["k", "n", "x"]) both(v, 0, 49, 51);
    for (const m of more as Array<[string, number, number, number]>) both(...m);
    for (let sec = 10; sec <= 120; sec += 10) for (const v of ["k", "n", "x"]) if (seen(v, sec)) lines.push(["k", v, T0 + sec * S, 10, 1000, 30, "p"]);
    return `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
  };
  // Novig's reads stopped from 40 s to 80 s (the service restarted) and found 55 / 57 when they
  // came back: its 49 / 51 is not known to have stood while the other two moved, so there is no
  // gap against it, no signal on it, and the jump is timed between the other two
  const unread = analysePlay(parsePlay(build([["k", 60, 55, 57], ["x", 60, 55, 57], ["n", 85, 55, 57], ["k", 110, 55, 57.5]], (v, sec) => v !== "n" || sec <= 40 || sec > 80)));
  // read for the first 40 seconds, and again from the ten seconds its line at 90 was summed over: 70 of 110
  assert.equal(unread.coverage.find((c) => c.venue === "novig")!.usedShare, 0.636);
  assert.deepEqual([unread.locks.length, unread.signals.length], [0, 0]);
  assert.deepEqual(unread.jumps.map((j) => j.order.map((o) => o.venue)), [["kalshi", "prophetx"]]);
  // the same record with Novig read throughout: its stale offer is a gap and a signal
  const read = analysePlay(parsePlay(build([["k", 60, 55, 57], ["x", 60, 55, 57], ["k", 110, 55, 57.5]])));
  assert.deepEqual([read.locks.length > 0, read.signals.some((s) => s.venue === "novig" && s.side === "away")], [true, true]);
  // the gap was still open when the record ended: its life runs to the last reading, and it says so
  const open = read.locks.find((l) => l.away === "novig" && l.home === "kalshi")!;
  assert.deepEqual([open.openEnded, open.lifeMs, open.edge, open.stood], [true, 50_000, 400, true]);

  // Kalshi's stream dropped at 59 s and its book came back at 70 s: for those seconds it has no price
  const holed = parsePlay(build([["x", 60, 55, 57], ["n", 61, 55, 57], ["k", 70, 55, 57], ["k", 110, 55, 57.5]]) + `${JSON.stringify(["h", "k", T0 + 59 * S, "the connection closed"])}\n`);
  const dropped = analysePlay(holed);
  assert.deepEqual(dropped.locks.filter((l) => l.away === "kalshi" || l.home === "kalshi"), []);
  assert.deepEqual(dropped.signals.filter((s) => s.venue === "kalshi"), []);

  // a price that goes to 56 and is back at 50 twenty seconds later is not a move anyone led
  const back = analysePlay(parsePlay(build([["k", 60, 55, 57], ["x", 60, 55, 57], ["n", 61, 55, 57], ["k", 70, 49, 51], ["x", 70, 49, 51], ["n", 71, 49, 51], ["k", 110, 49, 51.5]])));
  assert.equal(back.jumps.length, 0);

  // no venue read often enough: nothing timed, and said
  const none = analysePlay(parsePlay(build([["k", 60, 55, 57]], () => false)));
  assert.deepEqual([none.jumps.length, none.locks.length, none.signals.length], [0, 0, 0]);
  assert.deepEqual(none.notes, ["No venue was read often enough in this record to time anything."]);
  assert.equal(none.coverage[0].leftOut, "no record of when it was read");
});

test("the settings: on unless switched off, Kalshi's stream only with both halves of a key, and Polymarket US's live read only when asked for", () => {
  assert.equal(playFromEnv({ SPORTS_PLAY: "off" }), null);
  assert.equal(playFromEnv({ SPORTS_PLAY: "0" }), null);
  const plain = playFromEnv({})!;
  assert.deepEqual([plain.kalshiKey, plain.polyFreshMs, plain.record], [null, undefined, { maxMbADay: undefined, keepDays: undefined }]);
  const ed = generateKeyPairSync("ed25519");
  const pem = String(ed.privateKey.export({ type: "pkcs8", format: "pem" }));
  const env = { KALSHI_API_KEY_ID: "key-1", KALSHI_PRIVATE_KEY_PEM: pem, SPORTS_PLAY_POLY_FRESH_SEC: "2", SPORTS_PLAY_MAX_MB_A_DAY: "100", SPORTS_PLAY_KEEP_DAYS: "0", SPORTS_PLAY_KALSHI_SEC: "0.5", SPORTS_PLAY_SCORES_SEC: "3" };
  const set = playFromEnv(env)!;
  assert.equal(set.kalshiKey?.keyId, "key-1");
  assert.deepEqual([set.polyFreshMs, set.record, set.everyMs], [2000, { maxMbADay: 100, keepDays: 0 }, { kalshi: 500, novig: undefined, prophetx: undefined, scores: 3000 }]);
  // the key is there and the stream is switched off: the key is left alone
  assert.equal(playFromEnv({ ...env, SPORTS_PLAY_KALSHI_STREAM: "off" })!.kalshiKey, null);
  assert.equal(playFromEnv({ KALSHI_API_KEY_ID: "key-1" })!.kalshiKey, null);
});

function handFeed(): PriceSource & { watched: string[]; tick: (t: BookTick) => void; started: boolean } {
  const self = {
    name: "by hand",
    watched: [] as string[],
    started: false,
    tick: (_t: BookTick) => {},
    start(onTick: (t: BookTick) => void) {
      self.tick = onTick;
      self.started = true;
    },
    stop() {
      self.started = false;
    },
    watch(symbols: Iterable<string>) {
      self.watched = [...symbols].sort();
    },
    health: () => ({ feed: "by hand" }),
  };
  return self;
}

interface Out {
  status: number;
  headers: Record<string, string>;
  body: string;
}
function ask(collector: SportsCollector, path: string, via: "host" | "audience" = "host"): Promise<Out> {
  return new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error(`${path}: no answer`)), 5000);
    const out: Out = { status: 0, headers: {}, body: "" };
    const res = new PassThrough() as PassThrough & { writeHead: (status: number, headers?: Record<string, string>) => unknown };
    res.writeHead = (status, headers = {}) => ((out.status = status), (out.headers = headers), res);
    const chunks: Buffer[] = [];
    res.on("data", (c: Buffer) => chunks.push(c));
    res.on("end", () => {
      clearTimeout(late);
      out.body = Buffer.concat(chunks).toString("utf8");
      resolve(out);
    });
    const url = new URL(path, "http://localhost");
    const req = { method: "GET", headers: {} } as unknown as IncomingMessage;
    const taken = via === "audience" ? collector.audience(req, res as unknown as ServerResponse, url) : collector.handle(req, res as unknown as ServerResponse, url.pathname, url);
    if (!taken) reject(new Error(`${path}: not one of the collector's paths`));
  });
}

test("the service: a game about to start is read by every source and by the Crypto.com poll, and its record is served as a list, a replay, a summary and a file, under the internal key alone", async (t) => {
  const dir = tmp("svc");
  mkdirSync(join(dir, "seed"));
  const EVENT = "NBA-00002-261109-M";
  const pair: Record<Side, string> = { away: `NX.F.OPT.${EVENT}.O.1.1.20270731`, home: `NX.F.OPT.${EVENT}.O.1.2.20270731` };
  // five minutes before the start: inside the play record's lead, and not yet in play for the fine record
  const start = Date.now() + 5 * 60_000;
  const game = gameAt(start, KEY, [listing("kalshi", TICKERS.join("|"), 0.07), listing("novig", "nv-1", 0.03, { feeThetaLive: 0.06 }), listing("cryptocom", EVENT, 0, { feeFlatCents: 2, startsAt: new Date(start).toISOString() })]);
  const tomorrow = gameAt(start + 86_400_000, "nba:BOS:NYK:2026-11-10", [listing("kalshi", "A|B", 0.07)]);
  const feed = handFeed();
  const src = handSource("novig");
  let boardDown = false;
  const collector = new SportsCollector({
    dataDir: join(dir, "data"),
    log: () => {},
    readGames: async (_now, health) => {
      if (!boardDown) return [game, tomorrow];
      health.kalshi = { ok: false, ms: 1, detail: "no answer within 45s" };
      return [];
    },
    tape: { seedDir: join(dir, "seed") },
    standing: { source: feed, pairs: new Map([[EVENT, pair]]) },
    play: { sources: [src] },
    audienceKeys: { prospect: READER, internal: INTERNAL },
    hostKeys: ["host-key"],
  });
  collector.start();
  t.after(() => collector.stop());
  await until("the first cycle", () => feed.started && src.games.length === 1 && src.sink !== null);
  assert.deepEqual(src.games, [KEY]);
  // the game's two Crypto.com contracts are read from now, before it is in play
  assert.deepEqual(feed.watched, [pair.away, pair.home].sort());
  const now = Date.now();
  const sink = src.sink!;
  sink.quote("novig", KEY, "away", now, 0, { bidCents: 48.5, bidQty: 500, askCents: 51, askQty: 500 });
  sink.read("novig", KEY, now, 30, "p");
  feed.tick({ symbol: pair.home, t: now + 5, bid: 4700, bidQty: 30_000, ask: 5000, askQty: 20_000 });
  // a cycle the board did not answer lets no game go
  boardDown = true;
  await collector.collectOnce(new Date());
  assert.deepEqual(src.games, [KEY]);
  const health = collector.health() as { play: { gamesBeingRead: number; games: string[]; feeds: Record<string, unknown> } };
  assert.deepEqual([health.play.gamesBeingRead, health.play.games, Object.keys(health.play.feeds)], [1, [KEY], ["novig", "reference"]]);

  // on stop what was held is written
  collector.stop();
  assert.equal(src.stopped, true);
  const lines = linesOf(join(dir, "data", "play"));
  assert.deepEqual(lines.slice(1), [["q", "n", "a", now, 0, 4850, 50_000, 5100, 50_000], ["q", "c", "h", now + 5, 0, 4700, 30_000, 5000, 20_000], ["k", "n", now, 1, 0, 30, "p"]]);
  assert.deepEqual((lines[0] as PlayHead).venues, { kalshi: { id: TICKERS.join("|"), fee: { theta: 0.07 } }, novig: { id: "nv-1", fee: { theta: 0.06 }, feePre: { theta: 0.03 } }, cryptocom: { id: EVENT, fee: { theta: 0, flat: 2 } } });

  // the list
  const list = JSON.parse((await ask(collector, "/api/play")).body) as { ok: boolean; label: string; games: Array<{ key: string; gzipped: boolean }>; recording: { files: number } };
  assert.deepEqual([list.ok, list.games.map((g) => [g.key, g.gzipped]), list.recording.files], [true, [["nba_CLE_CHA_2026-11-09", false]], 1]);
  assert.match(list.label, /^paper only: /);
  // one game, by its key as the board writes it or as its file is named
  for (const key of [KEY, "nba_CLE_CHA_2026-11-09"]) {
    const one = await ask(collector, `/api/play/game?key=${encodeURIComponent(key)}`);
    const body = JSON.parse(one.body) as { ok: boolean; key: string; game: string; coverage: Array<{ venue: string; how: string }>; summary: { games: number } };
    assert.deepEqual([one.status, body.ok, body.key, body.game, body.summary.games], [200, true, KEY, "Cleveland Cavaliers at Charlotte Hornets", 1]);
    assert.deepEqual(body.coverage.filter((c) => c.how !== "none").map((c) => c.venue), ["novig", "cryptocom"]);
  }
  assert.equal((await ask(collector, "/api/play/game?key=nba:XXX:YYY:2026-11-09")).status, 404);
  assert.equal((await ask(collector, "/api/play/game?key=..%2F..%2Fetc%2Fpasswd")).status, 404);
  const bad = await ask(collector, `/api/play/game?key=${KEY}&edge=99`);
  assert.deepEqual([bad.status, JSON.parse(bad.body).error], [400, 'edge must be a number from 0 to 20; it was "99".']);
  // every game of the last days added up
  const sum = JSON.parse((await ask(collector, "/api/play/summary?days=1")).body) as { ok: boolean; days: number; summary: { games: number }; games: Array<{ key: string }> };
  assert.deepEqual([sum.ok, sum.days, sum.summary.games, sum.games.map((g) => g.key)], [true, 1, 1, [KEY]]);
  assert.equal((await ask(collector, `/api/play/summary?days=${PLAY_CAPS.maxDays + 1}`)).status, 400);
  // the file itself
  const file = await ask(collector, `/api/play/file?key=${KEY}`);
  assert.deepEqual([file.status, file.headers["content-type"], file.headers["content-disposition"]], [200, "application/x-ndjson", 'attachment; filename="nba_CLE_CHA_2026-11-09.play.jsonl"']);
  assert.equal(file.body, readFileSync(join(dir, "data", "play", "nba_CLE_CHA_2026-11-09.play.jsonl"), "utf8"));
  assert.equal((await ask(collector, "/api/play/file?key=nope")).status, 404);

  // a host whose key others hold serves the board alone: none of the record's paths are its own
  const noRes = { writeHead: () => noRes, end: () => {} } as unknown as ServerResponse;
  for (const path of PLAY_PATHS) assert.equal(collector.handle({} as IncomingMessage, noRes, path, new URL(path, "http://localhost"), { lockPages: false }), false, path);
  assert.equal(collector.handle({} as IncomingMessage, noRes, "/play", new URL("/play", "http://localhost")), false);

  // the company's own: the page and the same JSON under the internal key, and under no other
  for (const k of ["", `?k=${READER}`, "?k=host-key"]) {
    for (const path of ["/lockin/play", "/lockin/api/play", "/lockin/api/play/summary", "/lockin/api/play/file"]) {
      const shut = await ask(collector, `${path}${k}${path.endsWith("file") ? `${k ? "&" : "?"}key=${KEY}` : ""}`, "audience");
      assert.deepEqual([shut.status, shut.body], [404, "not found"], `${path}${k}`);
    }
  }
  for (const path of ["/prospect/play", "/prospect/api/play"]) assert.notEqual((await ask(collector, `${path}?k=${READER}`, "audience")).status, 200, path);
  const inList = await ask(collector, `/lockin/api/play?k=${INTERNAL}`, "audience");
  assert.deepEqual([inList.status, inList.headers["cache-control"], inList.headers["x-robots-tag"], JSON.parse(inList.body).games.length], [200, "no-store", "noindex, nofollow", 1]);
  assert.equal((await ask(collector, `/lockin/api/play/file?k=${INTERNAL}&key=${KEY}`, "audience")).body, file.body);
  const page = await ask(collector, `/lockin/play?k=${INTERNAL}&days=1`, "audience");
  assert.deepEqual([page.status, page.headers["content-type"], page.headers["referrer-policy"], page.headers["cache-control"], page.headers["x-robots-tag"]], [200, "text/html; charset=utf-8", "no-referrer", "no-store", "noindex, nofollow"]);
  const html = page.body;
  assert.match(html, /<h1>[^<]*[Ii]n play[^<]*<\/h1>/);
  assert.ok(html.includes("<b>In play</b>") && html.includes("Cleveland Cavaliers at Charlotte Hornets"));
  for (const bad of ["\u2014", "\u2013", "NaN", "undefined", "Infinity", "[object", READER, "host-key"]) assert.ok(!html.includes(bad), `the page says "${bad}"`);
  // it links to the internal pages alone, each with the internal key
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(hrefs.length >= 6 && hrefs.every((h) => h.startsWith("/lockin") && h.includes(`k=${INTERNAL}`)), hrefs.join(" "));
  assert.ok(hrefs.includes(`/lockin/api/play/game?k=${INTERNAL}&amp;key=${encodeURIComponent(KEY)}`) || hrefs.some((h) => h.startsWith("/lockin/api/play/game?") && h.includes("nba")), hrefs.join(" "));
  assert.ok((await ask(collector, `/lockin?k=${INTERNAL}`, "audience")).body.includes(`<a href="/lockin/play?k=${INTERNAL}">In play</a>`));
  assert.equal((await ask(collector, `/lockin/play?k=${INTERNAL}&days=${PLAY_CAPS.maxDays + 1}`, "audience")).status, 400);

  // a collector built without it serves none of this and reads nothing
  const bare = new SportsCollector({ dataDir: join(dir, "bare"), log: () => {}, readGames: async () => [], audienceKeys: { internal: INTERNAL } });
  assert.equal(bare.health().play, "off");
  assert.equal((await ask(bare, "/api/play")).status, 404);
  assert.equal((await ask(bare, `/lockin/api/play?k=${INTERNAL}`, "audience")).status, 404);
  assert.equal((await ask(bare, `/lockin/play?k=${INTERNAL}`, "audience")).status, 404);
  bare.stop();
});

// ---------------------------------------------------------------------------
// a stream's own clock
// ---------------------------------------------------------------------------

/**
 * A game in which this machine was slow once. Kalshi's stream stamps each change; every change
 * arrives 23 ms after its stamp (the road and the two clocks) but the one that matters, which
 * arrives 900 ms after it: the price moved on Kalshi at 60.0 s and was read here at 60.9 s,
 * after ProphetX's poll had seen its own move at 60.6 s.
 */
function slowOnceGame(version: number): string {
  const S = 1000;
  const QTY = 50_000;
  const head: PlayHead = { ...HEAD, venues: { kalshi: { id: "k", fee: { theta: 0.07 } }, novig: { id: "n", fee: { theta: 0.06 } }, prophetx: { id: "x", fee: { theta: 0 } } } };
  const lines: unknown[] = [{ k: "g", v: version, ...head }];
  const both = (v: string, ms: number, venueMs: number, bid: number, ask: number, qty = QTY): void => {
    lines.push(["q", v, "a", ms, venueMs, bid * 100, qty, ask * 100, qty]);
    lines.push(["q", v, "h", ms, venueMs, (100 - ask) * 100, qty, (100 - bid) * 100, qty]);
  };
  // the snapshot at the start carries no stamp
  both("k", T0, 0, 49, 51);
  for (const v of ["n", "x"]) both(v, T0, 0, 49, 51);
  // thirty quiet changes of size on Kalshi, each 23 ms on the road
  for (let i = 1; i <= 30; i += 1) both("k", T0 + i * S, T0 + i * S - 23, 49, 51, QTY + i * 100);
  both("k", T0 + 60.9 * S, T0 + 60 * S - 23, 55, 57);
  both("x", T0 + 60.6 * S, 0, 55, 57);
  both("n", T0 + 62.5 * S, 0, 55, 57);
  for (let sec = 10; sec <= 100; sec += 10) {
    lines.push(["k", "k", T0 + sec * S, 10, 1000, 0, "s"]);
    lines.push(["k", "n", T0 + sec * S, 10, 1000, 40, "p"]);
    lines.push(["k", "x", T0 + sec * S, 10, 1000, 35, "p"]);
  }
  both("k", T0 + 95 * S, T0 + 95 * S - 23, 55, 57, 40_000);
  return `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;
}

test("a stream that stamps its changes is timed by its own clock, so a moment this machine was slow is not read as the venue being slow; a file from before the stamps were kept apart is timed by arrival", () => {
  const at = (sec: number): number => T0 + sec * 1000;
  const now = analysePlay(parsePlay(slowOnceGame(2)));
  // 64 changes carried a stamp; the least any took to arrive was 23 ms; one pair arrived 900 ms later than that
  const kalshi = now.coverage.find((c) => c.venue === "kalshi")!;
  assert.deepEqual(kalshi, { venue: "kalshi", how: "stream", quotes: 66, trades: 0, readGapMs: 0, usedShare: 1, clock: { stamped: 64, leastMs: 23, driftMs: 0, lateMs: { median: 0, p99: 900, max: 900 } } });
  assert.equal(now.coverage.find((c) => c.venue === "novig")!.clock, undefined);
  // Kalshi is put where its own clock has it, 60.0 s, ahead of ProphetX's read at 60.6 s: first seen, not second
  assert.deepEqual(now.jumps.map((j) => j.order), [
    [
      { venue: "kalshi", ms: at(60), readGapMs: 0 },
      { venue: "prophetx", ms: at(60.6), readGapMs: 1000 },
      { venue: "novig", ms: at(62.5), readGapMs: 1000 },
    ],
  ]);
  const sum = summarisePlay([now]).jumps;
  assert.deepEqual(sum.byVenue.map((v) => [v.venue, v.firstSeen]), [["kalshi", 1], ["novig", 0], ["prophetx", 0]]);

  // the same lines under version 1, where a stamp may be this machine's own time: timed by arrival, and ProphetX is seen first
  const before = analysePlay(parsePlay(slowOnceGame(1)));
  assert.equal(before.coverage.find((c) => c.venue === "kalshi")!.clock, undefined);
  assert.deepEqual(before.jumps[0].order.map((o) => [o.venue, o.ms]), [["prophetx", at(60.6)], ["kalshi", at(60.9)], ["novig", at(62.5)]]);
  // a file begun under one version and gone on under the other is the older throughout
  const mixed = parsePlay(`${slowOnceGame(1)}${slowOnceGame(2)}`);
  assert.equal(mixed.version, 1);

  // each time, in the file's order
  const q = (ms: number, venueMs: number) => ({ ms, venueMs, bid: 1, bidQty: 1, ask: 2, askQty: 1 });
  assert.deepEqual(
    playOwnTimes(
      [
        q(1_000, 0), // no stamp: its arrival
        q(1_300, 950), // stamped before the change ahead of it arrived: never before that one
        q(1_400, 1_370), // 30 ms on the road, 20 the least: 10 ms earlier than it arrived
        q(1_500, 1_490), // faster than the least: never later than its arrival
        q(20_000, 1_600), // a stamp that would move it more than ten seconds: not believed
      ],
      20,
    ),
    [1_000, 1_000, 1_390, 1_500, 20_000],
  );
  // a venue that stamps in whole seconds: each change is put at the end of its second, so it is never timed early
  assert.deepEqual(playOwnTimes([q(61_500, 60_000), q(61_010, 60_000)].reverse(), 20, 1000), [61_010, 61_019]);
  const coarse = analysePlay(parsePlay(slowOnceGame(2).replace(/("q","k","[ah]",\d+,)(\d+)/g, (_m, head: string, stamp: string) => `${head}${Math.floor(Number(stamp) / 1000) * 1000}`)));
  const c = coarse.coverage.find((v) => v.venue === "kalshi")!.clock!;
  assert.deepEqual([c.stepMs, c.leastMs], [1000, 1000]);
  // 59 s stamped, the end of that second plus the least is past its arrival: left where it arrived, behind ProphetX
  assert.deepEqual(coarse.jumps[0].order.map((o) => [o.venue, o.ms]), [["prophetx", at(60.6)], ["kalshi", at(60.9)], ["novig", at(62.5)]]);
  assert.equal(PLAY_CLOCK_MAX_LATE_MS, 10_000);

  // a venue whose stamp is not the time of the change (its last trade's, say): here every change after the first
  // second carries a stamp four seconds older than it should. Changes that usually arrive four seconds after
  // their stamps are not stamped when they were made: the clock is left alone, and the game is timed by arrival
  const trails = analysePlay(parsePlay(slowOnceGame(2).replace(/("q","k","[ah]",)(\d+),(\d+)/g, (_m, head: string, ms: string, stamp: string) => `${head}${ms},${Number(ms) > T0 + 1000 && Number(stamp) > 0 ? Number(stamp) - 4000 : stamp}`)));
  const left = trails.coverage.find((v) => v.venue === "kalshi")!;
  assert.deepEqual([left.clock, left.clockLeft], [undefined, "its stamps are usually 4.0s older than the fastest arrival: not the time its book changed"]);
  assert.deepEqual(trails.jumps[0].order.map((o) => [o.venue, o.ms]), [["prophetx", at(60.6)], ["kalshi", at(60.9)], ["novig", at(62.5)]]);
  assert.equal(PLAY_CLOCK_USUAL_MAX_MS, 2_000);
});

// ---------------------------------------------------------------------------
// the time ahead: Kalshi and Polymarket US read from hours before a game's start
// ---------------------------------------------------------------------------

const HOUR = 3_600_000;
/** where a three-hour time ahead of the game begins */
const A0 = T0 - 3 * HOUR;

test("the record's time ahead: each line says it is of the time ahead, a size waits thirty seconds and a count of reads a minute, the lines go to the disk every ten seconds, and the game's own lines begin as in a file that began there", () => {
  const dir = tmp("ahead-record");
  const rec = new PlayRecord(dir, undefined, { log: () => {} });
  const path = join(dir, "nba_CLE_CHA_2026-11-09.play.jsonl");
  rec.ahead(KEY, true);
  rec.head(HEAD);
  rec.quote("kalshi", KEY, "away", q(A0, 4900, 50_000, 5100, 50_000));
  // the first flush gives the game its own moment inside the ten seconds, and writes nothing yet
  rec.flush(A0);
  assert.equal(existsSync(path), false);
  rec.flush(A0 + PLAY_AHEAD_FLUSH_MS);
  assert.deepEqual(linesOf(dir), [{ k: "g", v: 3, ...HEAD }, ["q", "k", "a", A0, 0, 4900, 50_000, 5100, 50_000, 1]]);
  // a size alone: held past the two seconds of a game being played, written thirty seconds after the line before it
  rec.quote("kalshi", KEY, "away", q(A0 + 11_000, 4900, 40_000, 5100, 50_000));
  rec.flush(A0 + 2 * PLAY_AHEAD_FLUSH_MS);
  assert.equal(linesOf(dir).length, 2);
  rec.flush(A0 + PLAY_AHEAD_SIZE_EVERY_MS);
  assert.deepEqual(linesOf(dir).slice(2), [["q", "k", "a", A0 + 11_000, 0, 4900, 40_000, 5100, 50_000, 1]]);
  // a price change is a line at once, and it waits for the game's next turn at the disk
  rec.quote("kalshi", KEY, "away", q(A0 + 31_000, 5000, 40_000, 5200, 50_000, A0 + 30_990));
  rec.flush(A0 + 31_000);
  assert.equal(linesOf(dir).length, 3);
  // a second of the stream heard, every second for a minute: one line, not six
  for (let i = 0; i <= 60; i += 1) rec.read("kalshi", KEY, A0 + i * 1000, 0, "s");
  rec.trade(KEY, { venue: "polymarket_us", side: "away", ms: A0 + 40_000, price: 5100, qty: 2500, buy: false });
  rec.hole("polymarket_us", KEY, A0 + 50_000, "the connection closed");
  rec.flush(A0 + 60_000);
  assert.deepEqual(linesOf(dir).slice(3), [
    ["q", "k", "a", A0 + 31_000, A0 + 30_990, 5000, 40_000, 5200, 50_000, 1],
    ["k", "k", A0 + PLAY_AHEAD_SEEN_EVERY_MS, 61, 1000, 0, "s", 1],
    ["t", "p", "a", A0 + 40_000, 5100, 2500, 0, 1],
    ["h", "p", A0 + 50_000, "the connection closed", 1],
  ]);

  // the game's own reading begins: the size that was waiting and the reads not yet summed are lines of the time
  // ahead, and the book as it was a moment ago is a line again, as the first of a file that began here
  const B0 = T0 - PLAY_LEAD_MS;
  rec.quote("kalshi", KEY, "away", q(B0 - 5_000, 5000, 30_000, 5200, 50_000));
  rec.read("kalshi", KEY, B0 - 1_000, 0, "s");
  rec.ahead(KEY, false);
  rec.quote("kalshi", KEY, "away", q(B0, 5000, 30_000, 5200, 50_000));
  rec.trade(KEY, { venue: "kalshi", side: "home", ms: B0 + 500, price: 4900, qty: 100, buy: true });
  rec.read("kalshi", KEY, B0, 0, "s");
  rec.hole("novig", KEY, B0 + 600, "no answer");
  // and it is written every second from here, as any game being played
  rec.flush(B0 + 1_000);
  assert.deepEqual(linesOf(dir).slice(7), [
    ["q", "k", "a", B0 - 5_000, 0, 5000, 30_000, 5200, 50_000, 1],
    ["k", "k", B0 - 1_000, 1, B0 - 1_000 - (A0 + 60_000), 0, "s", 1],
    ["q", "k", "a", B0, 0, 5000, 30_000, 5200, 50_000],
    ["t", "k", "h", B0 + 500, 4900, 100, 1],
    ["h", "n", B0 + 600, "no answer"],
  ]);

  // read back: the game's own lists hold its own lines and nothing of the time ahead, which is kept beside them
  const game = readPlayFile(listPlayFiles(dir)[0])!;
  assert.deepEqual([game.version, game.unread], [3, 0]);
  assert.deepEqual(game.quotes, { kalshi: { away: [q(B0, 5000, 30_000, 5200, 50_000)], home: [] } });
  assert.deepEqual(game.trades, [{ venue: "kalshi", side: "home", ms: B0 + 500, price: 4900, qty: 100, buy: true }]);
  assert.deepEqual([game.seen, game.holes], [{}, [{ venue: "novig", ms: B0 + 600, why: "no answer" }]]);
  assert.deepEqual(game.ahead.quotes.kalshi!.away.map((x) => [x.ms - A0, x.venueMs ? x.venueMs - A0 : 0, x.bid, x.bidQty]), [[0, 0, 4900, 50_000], [11_000, 0, 4900, 40_000], [31_000, 30_990, 5000, 40_000], [B0 - 5_000 - A0, 0, 5000, 30_000]]);
  assert.deepEqual(game.ahead.trades, [{ venue: "polymarket_us", side: "away", ms: A0 + 40_000, price: 5100, qty: 2500, buy: false }]);
  assert.deepEqual(game.ahead.seen.kalshi!.map((x) => [x.ms, x.reads, x.how]), [[A0 + 60_000, 61, "s"], [B0 - 1_000, 1, "s"]]);
  assert.deepEqual(game.ahead.holes, [{ venue: "polymarket_us", ms: A0 + 50_000, why: "the connection closed" }]);
  assert.deepEqual(playAheadCounts(game), { fromMs: A0, toMs: B0 - 1_000, venues: [{ venue: "kalshi", quotes: 4, trades: 0, holes: 0 }, { venue: "polymarket_us", quotes: 0, trades: 1, holes: 1 }], only: false });
  // a file with no time ahead has none to count, and one that holds nothing else is of a game not played yet
  assert.equal(playAheadCounts(parsePlay(replayGame())), null);
  const lines = readFileSync(path, "utf8").split("\n");
  assert.equal(playAheadCounts(parsePlay(lines.slice(0, 9).join("\n")))!.only, true);
  // the mark is read whatever version the head was written under
  assert.equal(parsePlay(readFileSync(path, "utf8").replace('"v":3', '"v":2')).quotes.kalshi!.away.length, 1);
});

test("the time ahead's limit: it stops at a day's ceiling of its own and the games being played are written on, and what it wrote is not counted against theirs", () => {
  const dir = tmp("ahead-cap");
  const logs: string[] = [];
  const rec = new PlayRecord(dir, undefined, { maxMbADay: 2, aheadMaxMbADay: 1, log: (l) => logs.push(l) });
  const PLAYED = "nba:BOS:NYK:2026-11-09";
  rec.ahead(KEY, true);
  rec.head(HEAD);
  rec.head({ ...HEAD, key: PLAYED });
  // 30,000 trades of 35 bytes and a line break each: a little over 1 MB of the time ahead
  for (let i = 0; i < 30_000; i += 1) rec.trade(KEY, { venue: "kalshi", side: "away", ms: A0 + i, price: 5000, qty: 100, buy: true });
  rec.flush(A0 + 30_000);
  rec.flush(A0 + 40_000);
  assert.equal(linesOf(dir).length, 30_001);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /the time ahead has written its day's limit of 1 MB; no more of it is recorded until the next UTC day \(SPORTS_PLAY_AHEAD_MAX_MB_A_DAY\)\. The games being played are written as before/);
  // more of the time ahead is not written, and is counted
  rec.trade(KEY, { venue: "kalshi", side: "away", ms: A0 + 50_000, price: 5000, qty: 100, buy: true });
  rec.flush(A0 + 51_000);
  assert.equal(linesOf(dir).length, 30_001);
  const ahead = rec.health().ahead as Record<string, unknown>;
  assert.deepEqual([ahead.games, ahead.linesThisRun, ahead.maxMbADay, ahead.stoppedForTheDay, ahead.linesNotWritten], [1, 30_001, 1, true, 1]);
  // a game being played is written all the same: 1.5 MB of it, which with the megabyte ahead is past the day's 2 MB
  // and is still under it, because the day's ceiling is the games' own
  for (let i = 0; i < 45_000; i += 1) rec.trade(PLAYED, { venue: "kalshi", side: "away", ms: A0 + i, price: 5000, qty: 100, buy: true });
  rec.flush(A0 + 52_000);
  assert.equal(linesOf(dir, PLAYED).length, 45_001);
  assert.deepEqual([rec.health().stoppedForTheDay, rec.health().linesNotWritten, logs.length], [undefined, undefined, 1]);
  rec.trade(PLAYED, { venue: "kalshi", side: "away", ms: A0 + 53_000, price: 5000, qty: 100, buy: true });
  rec.flush(A0 + 54_000);
  assert.equal(linesOf(dir, PLAYED).length, 45_002);
  // the next UTC day the time ahead is written again
  rec.trade(KEY, { venue: "kalshi", side: "away", ms: A0 + 86_400_000, price: 5000, qty: 100, buy: true });
  rec.flush(A0 + 86_400_000);
  assert.equal(linesOf(dir).length, 30_002);
});

/** A source that is heard on a stream: it remembers the games it was given, those ahead apart, and writes a book again when asked to. */
function heardSource(what: Venue): PlaySource & { games: string[]; ahead: string[]; sink: PlaySink | null; resent: string[][]; book: SideQuote } {
  const self = {
    what,
    games: [] as string[],
    ahead: [] as string[],
    sink: null as PlaySink | null,
    resent: [] as string[][],
    book: { bidCents: 49, askCents: 51, bidQty: 500, askQty: 500 } as SideQuote,
    streaming: true,
    watch(games: Game[], ahead: Game[] = []) {
      self.games = games.map((g) => g.key);
      self.ahead = ahead.map((g) => g.key);
    },
    start(sink: PlaySink) {
      self.sink = sink;
    },
    stop() {},
    resend(keys?: ReadonlySet<string>) {
      self.resent.push([...(keys ?? [])]);
      for (const key of keys ?? []) self.sink?.quote(what as Venue, key, "away", RESENT_AT, 0, self.book);
    },
    health: () => ({ feed: "by hand" }),
  };
  return self;
}
/** when a heard source writes its book again in these tests: the moment the game's own reading begins */
const RESENT_AT = T0 - PLAY_LEAD_MS;

test("the recorder's time ahead: off unless a league is given one; then Kalshi and Polymarket US alone are read of a game from that long before its start, in the record and nowhere else, and at ten minutes the game is read as it always was", () => {
  const two = (bid: number, ask: number, qty = 500): SideQuote => ({ bidCents: bid, askCents: ask, bidQty: qty, askQty: qty });
  const B0 = T0 - PLAY_LEAD_MS;
  // a source that is asked, which remembers what it was given as games ahead (none, ever)
  const asked = (what: Venue | "scores") => {
    const self = Object.assign(handSource(what), { ahead: [] as string[] });
    const games = self.watch.bind(self);
    self.watch = (list: Game[], ahead: Game[] = []) => {
      games(list);
      self.ahead = ahead.map((g) => g.key);
    };
    return self;
  };
  const sources = () => ({ kalshi: heardSource("kalshi"), poly: heardSource("polymarket_us"), novig: asked("novig"), scores: asked("scores") });

  // ---- off: no league has a time ahead unless it is given one ----
  const offDir = tmp("ahead-off");
  const off = sources();
  let now = A0;
  const plain = new PlayRecorder({ dir: offDir, log: () => {}, now: () => now, sources: Object.values(off), live: true });
  plain.watch([GAME], A0);
  plain.watch([GAME], B0 - 1);
  assert.deepEqual([off.kalshi.games, off.kalshi.ahead, plain.gamesAhead(), plain.writing(), existsSync(join(offDir, "nba_CLE_CHA_2026-11-09.play.jsonl"))], [[], [], [], [], false]);
  assert.match(String(plain.health().ahead), /^off: no league is read ahead of its start \(SPORTS_PLAY_AHEAD_HOURS\)$/);
  // a league given no more than the ten minutes it has anyway has none either
  assert.match(String(new PlayRecorder({ dir: offDir, log: () => {}, sources: [], aheadMs: { nba: PLAY_LEAD_MS } }).health().ahead), /^off: /);

  // ---- on for the NBA: three hours ----
  const dir = tmp("ahead-on");
  const on = sources();
  const rec = new PlayRecorder({ dir, log: () => {}, now: () => now, sources: Object.values(on), live: true, aheadMs: { NBA: 3 * HOUR } });
  // another league's game the same night, one with a date and no time, and one no order can be placed on anywhere
  const nhl: Game = { ...gameAt(T0 + HOUR, "nhl:BOS:NYR:2026-11-09"), league: "nhl" };
  const dateOnly: Game = { ...gameAt(T0, "nba:LAL:DEN:2026-11-09"), startSource: "date_only" };
  const elsewhere = gameAt(T0 + HOUR, "nba:MIA:ORL:2026-11-09", [listing("novig", "nv-9", 0.03)]);
  const board = [GAME, nhl, dateOnly, elsewhere];
  rec.watch(board, A0 - 1);
  assert.deepEqual([on.kalshi.ahead, rec.gamesAhead()], [[], []]);
  rec.watch(board, A0);
  // Kalshi's and Polymarket US's readers are given the game as one ahead; no other source hears of it, the score least of all
  assert.deepEqual([on.kalshi.ahead, on.poly.ahead, on.kalshi.games, on.poly.games], [[KEY], [KEY], [], []]);
  assert.deepEqual([on.novig.games, on.scores.games, on.novig.ahead, on.scores.ahead], [[], [], [], []]);
  // it is not one of the games being read: nothing that asks which games are being played is told of it
  assert.deepEqual([rec.watching(KEY), rec.games(), rec.gamesAhead().map((g) => g.key), rec.writing(), rec.watchingFile("nba_CLE_CHA_2026-11-09")], [false, [], [KEY], [KEY], true]);
  rec.start();
  const sink = on.kalshi.sink!;
  now = A0 + 1000;
  sink.quote("kalshi", KEY, "away", now, 0, two(49, 51));
  sink.quote("polymarket_us", KEY, "home", now, now - 40, two(48, 50));
  sink.read("kalshi", KEY, now, 0, "s");
  sink.trade("kalshi", KEY, "away", now + 5, 51, 12.5, true);
  sink.hole("polymarket_us", KEY, now + 10, "the connection closed");
  // every other venue's book of the game, its score and Crypto.com's contracts are not written, should anything hand them on
  sink.quote("novig", KEY, "away", now, 0, two(48.5, 51));
  sink.read("novig", KEY, now, 40, "p");
  sink.trade("novig", KEY, "away", now, 51, 1, true);
  sink.hole("prophetx", KEY, now, "no answer");
  sink.score(KEY, { ms: now, away: 0, home: 0, period: 0, clock: "", status: "SCHEDULED", note: "", situation: "" });
  rec.tick("cryptocom", KEY, "away", { symbol: "x", t: now, bid: 4700, bidQty: 30_000, ask: 5000, askQty: 20_000 });
  // nor anything of a game that is not in its time ahead
  sink.quote("kalshi", nhl.key, "away", now, 0, two(30, 31));
  rec.record.flush(now);
  rec.record.flush(now + PLAY_AHEAD_FLUSH_MS);
  assert.deepEqual(linesOf(dir), [
    { k: "g", v: 3, ...HEAD },
    ["q", "k", "a", now, 0, 4900, 50_000, 5100, 50_000, 1],
    ["q", "p", "h", now, now - 40, 4800, 50_000, 5000, 50_000, 1],
    ["t", "k", "a", now + 5, 5100, 1250, 1, 1],
    ["h", "p", now + 10, "the connection closed", 1],
  ]);
  assert.equal(listPlayFiles(dir).length, 1);
  // the live engine has not heard of the game: no board of it, no middle, nothing to send
  assert.deepEqual([rec.live!.board(now), (rec.health() as { gamesBeingRead: number }).gamesBeingRead, (rec.health() as { gamesAhead: number }).gamesAhead], [[], 0, 1]);
  const health = rec.health().ahead as { hoursBeforeTheStart: unknown; venues: unknown; games: unknown; written: { linesThisRun: number } };
  assert.deepEqual([health.hoursBeforeTheStart, health.venues, health.games, health.written.linesThisRun], [{ nba: 3 }, ["kalshi", "polymarket_us"], [KEY], 5]);

  // a pause of this process is a hole in the two books of the time ahead, in the record alone
  rec.stalled(now + 20_000, 2_000);
  // the board not answering once is not the game gone: it is read on for ten minutes, then let go
  rec.watch([], now + 60_000);
  assert.deepEqual(on.kalshi.ahead, [KEY]);
  rec.watch([], now + 60_000 + PLAY_AHEAD_UNLISTED_MS + 1);
  assert.deepEqual([on.kalshi.ahead, rec.writing()], [[], []]);
  rec.watch(board, now + 20 * 60_000);
  assert.deepEqual(on.kalshi.ahead, [KEY]);
  rec.record.flush(now + 21 * 60_000);
  rec.record.flush(now + 21 * 60_000 + PLAY_AHEAD_FLUSH_MS);
  assert.deepEqual(linesOf(dir).slice(5), [
    ["h", "k", now + 18_000, "this recorder did nothing for 2.0s", 1],
    ["h", "p", now + 18_000, "this recorder did nothing for 2.0s", 1],
    ["k", "k", now, 1, 0, 0, "s", 1],
    { k: "g", v: 3, ...HEAD },
  ]);

  // ---- ten minutes before the start: the game's own reading begins ----
  const at = linesOf(dir).length;
  on.kalshi.book = two(49, 51);
  now = B0;
  sink.quote("kalshi", KEY, "away", B0 - 1000, 0, two(49, 51));
  rec.watch(board, B0);
  assert.deepEqual([on.kalshi.games, on.poly.games, on.novig.games, on.scores.games, on.kalshi.ahead, on.poly.ahead], [[KEY], [KEY], [KEY], [KEY], [], []]);
  assert.deepEqual([rec.watching(KEY), rec.gamesAhead()], [true, []]);
  // each source heard on a stream was asked to write its books of this game again, and of no other
  assert.deepEqual([on.kalshi.resent, on.poly.resent], [[[KEY]], [[KEY]]]);
  // from here every venue is written, the score with them, and the live engine is told
  sink.quote("novig", KEY, "away", B0 + 100, 0, two(48.5, 51));
  sink.score(KEY, { ms: B0 + 200, away: 0, home: 0, period: 0, clock: "", status: "SCHEDULED", note: "", situation: "" });
  rec.tick("cryptocom", KEY, "away", { symbol: "x", t: B0 + 300, bid: 4700, bidQty: 30_000, ask: 5000, askQty: 20_000 });
  rec.record.flush(B0 + 1000);
  const own = linesOf(dir).slice(at);
  assert.deepEqual(own, [
    // the last of the time ahead
    ["q", "k", "a", B0 - 1000, 0, 4900, 50_000, 5100, 50_000, 1],
    // Kalshi's book as it stood a second before is a line again, and Polymarket US's with it: the game's own lines begin whole
    ["q", "k", "a", B0, 0, 4900, 50_000, 5100, 50_000],
    ["q", "p", "a", B0, 0, 4900, 50_000, 5100, 50_000],
    ["q", "n", "a", B0 + 100, 0, 4850, 50_000, 5100, 50_000],
    ["s", B0 + 200, 0, 0, 0, "", "SCHEDULED", "", ""],
    ["q", "c", "a", B0 + 300, 0, 4700, 30_000, 5000, 20_000],
  ]);
  const heard = rec.live!.board(B0 + 500) as Array<{ game: string; venues: Array<{ venue: string }> }>;
  assert.deepEqual([heard.length, heard[0].game, heard[0].venues.map((v) => v.venue).sort()], [1, KEY, ["cryptocom", "kalshi", "novig", "polymarket_us"]]);
  rec.stop();

  // ---- the same game read with no time ahead: its own lines are the same lines ----
  const sameDir = tmp("ahead-same");
  const same = sources();
  const without = new PlayRecorder({ dir: sameDir, log: () => {}, now: () => now, sources: Object.values(same), live: true });
  without.watch(board, B0);
  without.start();
  // a stream's first word of a book is the book: what the sources above wrote again
  for (const venue of ["kalshi", "polymarket_us"] as Venue[]) same.kalshi.sink!.quote(venue, KEY, "away", B0, 0, two(49, 51));
  same.kalshi.sink!.quote("novig", KEY, "away", B0 + 100, 0, two(48.5, 51));
  same.kalshi.sink!.score(KEY, { ms: B0 + 200, away: 0, home: 0, period: 0, clock: "", status: "SCHEDULED", note: "", situation: "" });
  without.tick("cryptocom", KEY, "away", { symbol: "x", t: B0 + 300, bid: 4700, bidQty: 30_000, ask: 5000, askQty: 20_000 });
  without.stop();
  const marked = (l: unknown): boolean => Array.isArray(l) && l[l.length - 1] === 1 && l.length === ({ q: 10, t: 8, k: 8, h: 5 } as Record<string, number>)[String(l[0])];
  const rest = (lines: unknown[]): unknown[] => lines.filter((l) => !marked(l) && !(l as { k?: string }).k);
  assert.deepEqual(rest(linesOf(dir)), rest(linesOf(sameDir)));
  const [a, b] = [readPlayFile(listPlayFiles(dir)[0])!, readPlayFile(listPlayFiles(sameDir)[0])!];
  assert.deepEqual({ ...a, ahead: b.ahead }, b);
  assert.equal(playAheadCounts(a)!.venues.length, 2);

  // ---- no more than so many at once, the soonest to start first ----
  const few = sources();
  const capped = new PlayRecorder({ dir: tmp("ahead-few"), log: () => {}, sources: Object.values(few), aheadMs: { nba: 3 * HOUR }, aheadMaxGames: 1 });
  const sooner = gameAt(T0 - 30 * 60_000, "nba:BOS:NYK:2026-11-09");
  capped.watch([GAME, sooner], A0);
  assert.deepEqual([few.kalshi.ahead, (capped.health().ahead as { leftOutAtTheLastLook: number }).leftOutAtTheLastLook], [[sooner.key], 1]);
  // a time ahead is never longer than three days, whatever it is set to
  const long = new PlayRecorder({ dir: tmp("ahead-long"), log: () => {}, sources: [], aheadMs: { nba: 400 * HOUR } });
  assert.deepEqual((long.health().ahead as { hoursBeforeTheStart: unknown }).hoursBeforeTheStart, { nba: PLAY_AHEAD_MAX_MS / HOUR });
});

test("a restart inside the time ahead: the next run goes on in the same file, which is left ungzipped until the game has been played, and a stop writes what was waiting", async () => {
  const dir = tmp("ahead-restart");
  const path = join(dir, "nba_CLE_CHA_2026-11-09.play.jsonl");
  const two = (bid: number, ask: number, qty = 500): SideQuote => ({ bidCents: bid, askCents: ask, bidQty: qty, askQty: qty });
  let now = A0 + 60_000;
  const run = (): { rec: PlayRecorder; kalshi: ReturnType<typeof heardSource> } => {
    const kalshi = heardSource("kalshi");
    const rec = new PlayRecorder({ dir, log: () => {}, now: () => now, sources: [kalshi, handSource("novig")], aheadMs: { nba: 3 * HOUR } });
    return { rec, kalshi };
  };
  // ---- the first run: half a second of the time ahead, then the process is stopped (a deploy) ----
  const first = run();
  first.rec.watch([GAME], now);
  first.rec.start();
  first.kalshi.sink!.quote("kalshi", KEY, "away", now, 0, two(49, 51));
  first.kalshi.sink!.quote("kalshi", KEY, "away", now + 400, 0, two(49, 51, 300));
  first.kalshi.sink!.read("kalshi", KEY, now + 400, 0, "s");
  // nothing has had its turn at the disk yet: the stop writes all of it, the size that was waiting and the count of reads too
  assert.equal(existsSync(path), false);
  first.rec.stop();
  assert.deepEqual(linesOf(dir), [
    { k: "g", v: 3, ...HEAD },
    ["q", "k", "a", now, 0, 4900, 50_000, 5100, 50_000, 1],
    ["q", "k", "a", now + 400, 0, 4900, 30_000, 5100, 30_000, 1],
    ["k", "k", now + 400, 1, 0, 0, "s", 1],
  ]);

  // ---- the second run, a minute later: the same file is gone on with, its head said again ----
  now += 60_000;
  const second = run();
  second.rec.watch([GAME], now);
  second.rec.start();
  assert.deepEqual([second.kalshi.ahead, second.rec.watchingFile("nba_CLE_CHA_2026-11-09")], [[KEY], true]);
  // the book as it was before the stop is a line again: this run has not written it
  second.kalshi.sink!.quote("kalshi", KEY, "away", now, 0, two(49, 51, 300));
  second.rec.record.flush(now);
  second.rec.record.flush(now + PLAY_AHEAD_FLUSH_MS);
  assert.deepEqual(linesOf(dir).slice(4), [{ k: "g", v: 3, ...HEAD }, ["q", "k", "a", now, 0, 4900, 30_000, 5100, 30_000, 1]]);
  // hours of a quiet book later the hourly pass leaves the file as it is: the game is being written
  const quiet = (ageMs: number): void => utimesSync(path, (now - ageMs) / 1000, (now - ageMs) / 1000);
  now += 2 * HOUR;
  quiet(2 * HOUR);
  await second.rec.maintain(now);
  assert.deepEqual(listPlayFiles(dir).map((f) => [f.name, f.gz]), [["nba_CLE_CHA_2026-11-09", false]]);
  // and should the game be let go (off the board for more than ten minutes), its file is still not gzipped while the
  // game has not started: gzipped now, the game would be in two files once it is played
  second.rec.watch([], now);
  second.rec.watch([], now + PLAY_AHEAD_UNLISTED_MS + 1);
  assert.equal(second.rec.watchingFile("nba_CLE_CHA_2026-11-09"), false);
  await second.rec.maintain(now + PLAY_AHEAD_UNLISTED_MS + 2);
  assert.deepEqual(listPlayFiles(dir).map((f) => [f.name, f.gz]), [["nba_CLE_CHA_2026-11-09", false]]);
  // nor is a card made of it: a card is for a game that is over
  const cards = await new PlayWork(dir).answer("/api/play/cards/build", new URLSearchParams(), now + PLAY_AHEAD_UNLISTED_MS + 2);
  assert.deepEqual([(cards.body as { built: unknown[] }).built, (cards.body as { onFile: number }).onFile, (cards.body as { failures: unknown[] }).failures], [[], 0, []]);

  // ---- the game's own reading begins, in the same file ----
  now = T0 - PLAY_LEAD_MS;
  second.rec.watch([GAME], now);
  assert.equal(second.rec.watching(KEY), true);
  second.kalshi.sink!.quote("novig", KEY, "away", now + 100, 0, two(48, 50));
  second.rec.stop();
  const game = readPlayFile(listPlayFiles(dir)[0])!;
  assert.deepEqual([listPlayFiles(dir).length, game.unread, game.head], [1, 0, HEAD]);
  // the time ahead of both runs, and the game's own lines apart from it
  assert.deepEqual(game.ahead.quotes.kalshi!.away.map((x) => [x.ms - A0, x.bidQty]), [[60_000, 50_000], [60_400, 30_000], [120_000, 30_000]]);
  assert.deepEqual([Object.keys(game.quotes), game.quotes.novig!.away.length], [["novig"], 1]);
  // once the game has started and its file has been quiet an hour, it is gzipped as any other
  now = T0 + 7 * HOUR;
  quiet(2 * HOUR);
  second.rec.watch([], now);
  await second.rec.maintain(now);
  assert.deepEqual(listPlayFiles(dir).map((f) => [f.name, f.gz]), [["nba_CLE_CHA_2026-11-09", true]]);
  assert.deepEqual(readPlayFile(listPlayFiles(dir)[0]), game);
});

/** The replay's game with a time ahead before it: three hours of Kalshi and Polymarket US at other prices, trades, holes, and a restart. */
function replayGameAhead(): string {
  const [head, ...rest] = replayGame().trimEnd().split("\n");
  const S = 1000;
  const lines: unknown[] = [];
  // Kalshi far from where the game begins, moving ten cents and back, and Polymarket US crossing it: read as the
  // game's own, each of these would be a jump, a gap between two venues and a stale price
  const both = (v: string, ms: number, bid: number, ask: number): void => {
    lines.push(["q", v, "a", ms, ms - 5, bid * 100, 70_000, ask * 100, 70_000, 1]);
    lines.push(["q", v, "h", ms, ms - 5, (100 - ask) * 100, 70_000, (100 - bid) * 100, 70_000, 1]);
  };
  for (let min = 0; min < 170; min += 1) {
    const ms = A0 + min * 60 * S;
    both("k", ms, min % 2 ? 30 : 40, min % 2 ? 32 : 42);
    both("p", ms + 500, min % 2 ? 45 : 25, min % 2 ? 47 : 27);
    lines.push(["k", "k", ms + 59 * S, 60, 1000, 0, "s", 1]);
    lines.push(["k", "p", ms + 59 * S, 2, 30_000, 25, "p", 1]);
    lines.push(["t", "k", min % 2 ? "a" : "h", ms + 700, 4100, 12_300, min % 2, 1]);
    lines.push(["t", "p", "a", ms + 800, 2600, 500, 1, 1]);
    if (min === 60) lines.push(["h", "k", ms + 900, "the connection closed", 1], JSON.parse(head));
    if (min === 90) lines.push(["h", "p", ms + 900, "this recorder did nothing for 2.0s", 1]);
  }
  return `${[head, ...lines.map((l) => JSON.stringify(l)), ...rest].join("\n")}\n`;
}

test("a file that begins hours before the game is read the same from where the game's own reading begins: the replay, the summary, the whole of it, the live engine put through it, the card and the pages give what they give of the file without the time ahead", async () => {
  const [plain, withAhead] = [parsePlay(replayGame()), parsePlay(replayGameAhead())];
  // the time ahead is there, and it is in none of the lists a reader of the game takes
  assert.deepEqual([withAhead.ahead.quotes.kalshi!.away.length, withAhead.ahead.quotes.polymarket_us!.home.length, withAhead.ahead.trades.length, withAhead.ahead.seen.kalshi!.length, withAhead.ahead.holes.length, withAhead.unread], [170, 170, 340, 170, 2, 0]);
  assert.deepEqual({ ...withAhead, ahead: plain.ahead }, plain);
  // the replay: every jump, gap, stale price, coverage and note
  assert.deepEqual(analysePlay(withAhead), analysePlay(plain));
  assert.ok(analysePlay(plain).jumps.length > 0 && analysePlay(plain).signals.length > 0);
  assert.deepEqual(summarisePlay([analysePlay(withAhead)]), summarisePlay([analysePlay(plain)]));
  assert.deepEqual(playView(analysePlay(withAhead), PLAY_RULES), playView(analysePlay(plain), PLAY_RULES));
  // the whole of it (the sportsbooks beside it and the fair price tested), the live engine put through the file, and the card
  assert.deepEqual(playWhole(withAhead), playWhole(plain));
  const [liveA, liveB] = [playThrough(withAhead, { tradable: ["kalshi", "polymarket_us", "novig", "prophetx"], minUsd: 0 }).events, playThrough(plain, { tradable: ["kalshi", "polymarket_us", "novig", "prophetx"], minUsd: 0 }).events];
  const shape = (events: typeof liveA): unknown[] => events.map((e) => ({ ...e, id: undefined, seq: undefined }));
  assert.ok(liveB.length > 0);
  assert.deepEqual(shape(liveA), shape(liveB));
  assert.deepEqual(cardOf(withAhead, playWhole(withAhead), PLAY_RULES, { file: null }), cardOf(plain, playWhole(plain), PLAY_RULES, { file: null }));

  // the pages, worked from the files as the service works them
  const [dirA, dirB] = [tmp("ahead-replay"), tmp("plain-replay")];
  writeFileSync(join(dirA, "nba_CLE_CHA_2026-11-09.play.jsonl"), replayGameAhead());
  writeFileSync(join(dirB, "nba_CLE_CHA_2026-11-09.play.jsonl"), replayGame());
  // and beside the first, a game not played yet: its file holds its time ahead and nothing else
  const notYet = replayGameAhead().split("\n").filter((l) => l.startsWith('{"k":"g"') || l.endsWith(",1]")).join("\n").replaceAll("nba:CLE:CHA:2026-11-09", "nba:BOS:NYK:2026-11-10");
  writeFileSync(join(dirA, "nba_BOS_NYK_2026-11-10.play.jsonl"), `${notYet}\n`);
  const [workA, workB] = [new PlayWork(dirA), new PlayWork(dirB)];
  const sumA = (await workA.answer("/api/play/summary", new URLSearchParams("days=14"))).body;
  const sumB = (await workB.answer("/api/play/summary", new URLSearchParams("days=14"))).body;
  // the game not played yet is no game to add up, and is said
  assert.equal(sumA.notPlayedYet, 1);
  assert.deepEqual({ ...sumA, notPlayedYet: undefined }, { ...sumB, notPlayedYet: undefined });
  assert.equal((sumB.summary as { games: number }).games, 1);
  const gameA = (await workA.answer("/api/play/game", new URLSearchParams(`key=${KEY}`))).body;
  const gameB = (await workB.answer("/api/play/game", new URLSearchParams(`key=${KEY}`))).body;
  // the replay of the game is the same; the time ahead is said beside it, in counts
  assert.deepEqual({ ...gameA, ahead: undefined }, { ...gameB, ahead: undefined });
  assert.deepEqual([gameB.ahead, (gameA.ahead as { only: boolean; venues: unknown[] }).only, (gameA.ahead as { venues: unknown[] }).venues], [undefined, false, [{ venue: "kalshi", quotes: 340, trades: 170, holes: 1 }, { venue: "polymarket_us", quotes: 340, trades: 170, holes: 1 }]]);
  const yet = (await workA.answer("/api/play/game", new URLSearchParams("key=nba:BOS:NYK:2026-11-10"))).body;
  assert.equal((yet.ahead as { only: boolean }).only, true);
});

test("the time ahead's settings: a league and its hours, off unless set, and what cannot be read is left out and said", () => {
  assert.deepEqual(playAheadFrom(undefined), { aheadMs: {}, problem: null });
  assert.deepEqual(playAheadFrom(""), { aheadMs: {}, problem: null });
  assert.deepEqual(playAheadFrom("nfl:36"), { aheadMs: { nfl: 36 * HOUR }, problem: null });
  assert.deepEqual(playAheadFrom(" NFL:36 , nba:1.5, nhl:off "), { aheadMs: { nfl: 36 * HOUR, nba: 1.5 * HOUR }, problem: null });
  const bad = playAheadFrom("nfl:36,mlb:4,nba:soon,nhl:100,nfl:1:2");
  assert.deepEqual(bad.aheadMs, { nfl: 36 * HOUR });
  assert.match(String(bad.problem), /^SPORTS_PLAY_AHEAD_HOURS: "mlb:4" names none of nfl, nba, nhl; "nba:soon" must be a league and its hours, more than 0 and no more than 72; "nhl:100" must be .*; "nfl:1:2" names none of nfl, nba, nhl: left out$/);
  // as the service reads them: nothing set, nothing changes
  const unset = playFromEnv({ SPORTS_PLAY: "1" });
  assert.deepEqual([unset?.aheadMs, unset?.aheadProblem, unset?.record], [undefined, undefined, { maxMbADay: undefined, keepDays: undefined }]);
  const set = playFromEnv({ SPORTS_PLAY: "1", SPORTS_PLAY_AHEAD_HOURS: "nfl:36", SPORTS_PLAY_AHEAD_MAX_MB_A_DAY: "50" });
  assert.deepEqual([set?.aheadMs, set?.record], [{ nfl: 36 * HOUR }, { maxMbADay: undefined, keepDays: undefined, aheadMaxMbADay: 50 }]);
  assert.match(String(playFromEnv({ SPORTS_PLAY: "1", SPORTS_PLAY_AHEAD_HOURS: "nfl" })?.aheadProblem), /"nfl" must be a league and its hours/);
});

const AHEAD_KEY = "nba:BOS:NYK:2026-11-10";
const AHEAD_TICKERS = ["KXNBAGAME-26NOV10BOSNYK-BOS", "KXNBAGAME-26NOV10BOSNYK-NYK"];
/** a game of the next night, still twenty hours from its start */
const AHEAD_GAME = gameAt(T0 + 20 * HOUR, AHEAD_KEY, [listing("kalshi", AHEAD_TICKERS.join("|"), 0.07), listing("novig", "nv-2", 0.03)]);

test("Kalshi without a key, a game ahead: its books are a read of their own every thirty seconds, made after the read of the games being played and never in it, and a refusal of it slows it alone", async () => {
  const asked: string[][] = [];
  let refuseAhead = false;
  let refuseAll = false;
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const tickers = new URL(String(input)).searchParams.getAll("tickers");
    asked.push(tickers);
    if (refuseAll || (refuseAhead && tickers.includes(AHEAD_TICKERS[0]))) return json({ error: "too many requests" }, 429);
    return json({ orderbooks: tickers.map((ticker) => ({ ticker, orderbook_fp: { yes_dollars: [["0.4100", "120.00"]], no_dollars: [["0.5700", "40.00"]] } })) });
  }) as typeof fetch;
  let now = T0;
  const src = new KalshiPlay({ fetchImpl, everyMs: 1000, now: () => now });
  const sink = catcher();
  src.watch([GAME], [AHEAD_GAME]);
  src.start(sink);
  await until("the first pass and the read ahead it started", () => src.health().passes === 1 && asked.length === 2);
  src.stop();
  // two reads: the games being played, then the games ahead, never the two in one
  assert.deepEqual(asked, [TICKERS, AHEAD_TICKERS]);
  assert.deepEqual(sink.got, [
    ["q", "kalshi", KEY, "away", 0, 41, 120, 43, 40],
    ["k", "kalshi", KEY, "p"],
    ["q", "kalshi", KEY, "home", 0, 41, 120, 43, 40],
    ["q", "kalshi", AHEAD_KEY, "away", 0, 41, 120, 43, 40],
    ["k", "kalshi", AHEAD_KEY, "p"],
    ["q", "kalshi", AHEAD_KEY, "home", 0, 41, 120, 43, 40],
  ]);
  // the book of a game ahead is not kept for its depth: nothing asks for it
  assert.deepEqual([src.asks(KEY, "away")?.length, src.asks(AHEAD_KEY, "away")], [1, null]);
  // a second later the games being played are read again and the games ahead are not: thirty seconds are theirs
  const pass = async (afterMs: number, reads: number): Promise<void> => {
    now += afterMs;
    const before = asked.length;
    await src.once();
    await until(`${reads} reads`, () => asked.length === before + reads);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(asked.length, before + reads);
  };
  await pass(1000, 1);
  await pass(28_000, 1);
  await pass(1000, 2);
  assert.deepEqual(asked.slice(-2), [TICKERS, AHEAD_TICKERS]);
  const ahead = (): Record<string, unknown> => src.health().ahead as Record<string, unknown>;
  assert.deepEqual([src.health().games, src.health().gamesAhead, src.health().booksPolled, ahead()], [1, 1, 8, { everySec: 30, booksPolled: 4, failed: 0 }]);

  // Kalshi refuses the read ahead: that read waits twice as long, and the games being played are read as before
  refuseAhead = true;
  await pass(30_000, 2);
  assert.deepEqual([ahead().everySec, ahead().slowedFromSec, ahead().failed, src.health().everySec, src.health().slowedFromSec, src.health().failed], [60, 30, 1, 1, undefined, 0]);
  await pass(30_000, 1);
  await pass(30_000, 2);
  assert.deepEqual([ahead().everySec, ahead().failed, src.health().everySec, src.health().failed], [120, 2, 1, 0]);
  // answered again, it is back to thirty seconds
  refuseAhead = false;
  await pass(120_000, 2);
  assert.deepEqual([ahead().everySec, ahead().slowedFromSec], [30, undefined]);
  // a read of the games being played that Kalshi refuses is not followed by a read ahead
  refuseAll = true;
  await pass(30_000, 1);
  assert.equal(src.health().failed, 1);
  refuseAll = false;

  // the game's own reading begins: its markets are read with the rest, every second
  src.watch([GAME, AHEAD_GAME], []);
  await pass(1000, 1);
  assert.deepEqual([asked[asked.length - 1], src.asks(AHEAD_KEY, "away")?.length], [[...TICKERS, ...AHEAD_TICKERS], 1]);
  // and a source that is no reader of the time ahead leaves such a game alone
  const scores = new ScoreFeed({ fetchImpl: (async () => json({ events: [] })) as typeof fetch, host: "https://scores.test/" });
  scores.watch([], [AHEAD_GAME]);
  assert.deepEqual([scores.health().games, scores.health().gamesAhead], [0, undefined]);
});

test("Kalshi with a key, a game ahead: its markets are more of the two subscriptions already open, asked for after those of the games being played, with their trades, and only its own book is written again when its reading begins", async () => {
  const ed = generateKeyPairSync("ed25519");
  const key = streamKeyFromEnv({ KALSHI_API_KEY_ID: "key-1", KALSHI_PRIVATE_KEY_PEM: String(ed.privateKey.export({ type: "pkcs8", format: "pem" })) }).key as StreamKey;
  const sockets: any[] = [];
  const subscribed: string[][] = [];
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((r) => wss.on("listening", () => r()));
  let sid = 0;
  wss.on("connection", (ws: any) => {
    sockets.push(ws);
    ws.on("message", (raw: Buffer) => {
      const m = JSON.parse(String(raw));
      if (m.cmd !== "subscribe") return;
      sid += 1;
      subscribed.push(m.params.market_tickers);
      ws.send(JSON.stringify({ id: m.id, type: "subscribed", msg: { channel: m.params.channels[0], sid } }));
    });
  });
  let polls = 0;
  const fetchImpl = (async () => {
    polls += 1;
    return json({ orderbooks: [] });
  }) as typeof fetch;
  const src = new KalshiPlay({ fetchImpl, key, log: () => {}, stream: { url: `ws://127.0.0.1:${(wss.address() as { port: number }).port}/trade-api/ws/v2`, backoffMs: [60_000] } });
  const sink = catcher();
  try {
    src.watch([GAME], [AHEAD_GAME]);
    src.start(sink);
    await until("both subscriptions", () => subscribed.length === 2);
    // one connection, the two channels, the games being played first
    assert.deepEqual([sockets.length, subscribed], [1, [[...TICKERS, ...AHEAD_TICKERS], [...TICKERS, ...AHEAD_TICKERS]]]);
    const say = (m: object): void => sockets[0].send(JSON.stringify(m));
    say({ type: "orderbook_snapshot", sid: 1, seq: 1, msg: { market_ticker: AHEAD_TICKERS[0], yes_dollars_fp: [["0.3000", "500.00"]], no_dollars_fp: [["0.6800", "700.00"]] } });
    say({ type: "orderbook_snapshot", sid: 1, seq: 2, msg: { market_ticker: TICKERS[0], yes_dollars_fp: [["0.4100", "120.00"]], no_dollars_fp: [["0.5700", "40.00"]] } });
    say({ type: "trade", sid: 2, seq: 1, msg: { market_ticker: AHEAD_TICKERS[1], yes_price_dollars: "0.6900", no_price_dollars: "0.3100", count_fp: "8.00", taker_side: "no", ts_ms: T0 + 700 } });
    await until("the trade", () => sink.got.some((g) => g[0] === "t"));
    assert.deepEqual(sink.got.filter((g) => g[0] !== "k"), [
      ["q", "kalshi", AHEAD_KEY, "away", 0, 30, 500, 32, 700],
      ["q", "kalshi", KEY, "away", 0, 41, 120, 43, 40],
      // the order that took the price sold the home club at 69 cents
      ["t", "kalshi", AHEAD_KEY, "home", T0 + 700, 69, 8, false],
    ]);
    // a line a second that the stream was being heard, of the game ahead as of the one being played
    await until("a second of the stream heard of both", () => [KEY, AHEAD_KEY].every((k) => sink.got.some((g) => g[0] === "k" && g[2] === k && g[3] === "s")), 2500);
    // while the stream is up nothing is polled, of either
    const before = polls;
    await src.once();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(polls, before);
    // the game's own reading begins: its book is written again, and no other
    src.watch([GAME, AHEAD_GAME], []);
    const at = sink.got.length;
    src.resend(new Set([AHEAD_KEY]));
    assert.deepEqual(sink.got.slice(at).filter((g) => g[0] === "q"), [["q", "kalshi", AHEAD_KEY, "away", 0, 30, 500, 32, 700]]);
    // nothing was asked for again: the markets were on the stream already
    assert.equal(subscribed.length, 2);
    // the connection drops: a hole in the game ahead as in the one being played
    src.watch([GAME], [AHEAD_GAME]);
    sockets[0].terminate();
    await until("the holes", () => sink.got.filter((g) => g[0] === "h").length === 2);
    assert.deepEqual(sink.got.filter((g) => g[0] === "h").map((g) => g[2]), [KEY, AHEAD_KEY]);
  } finally {
    src.stop();
    for (const ws of sockets) ws.terminate();
    await new Promise<void>((r) => wss.close(() => r()));
  }
});
