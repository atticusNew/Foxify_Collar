/**
 * Polymarket US's market stream in the play record: the handshake that is signed, what is asked
 * for, how a book that arrives is written for both clubs, the offers below the best, what is
 * done when the venue closes the stream or refuses the key, and the old read every 30 seconds
 * as what is fallen back on.
 *
 * No test here reaches the venue, and none holds a key of it: the key is made here and the
 * venue is a socket on this machine that speaks the wire the venue's documents give. That the
 * venue speaks it so is not shown by any of this.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-ignore the repo carries no type declarations for `ws`
import { WebSocketServer } from "ws";

import { polyUsSignerFromSecret } from "../src/eventCollar/crossVenue/polymarketUs";
import { playFromEnv } from "../src/sportsVenues/collector";
import type { LiveEvent, LiveSignal } from "../src/sportsVenues/playLive";
import { parsePlay } from "../src/sportsVenues/playRecord";
import { PlayRecorder } from "../src/sportsVenues/playRecorder";
import { PolyUsPlay, type PlaySink, type PlaySource } from "../src/sportsVenues/playSources";
import { POLY_US_STREAM_BATCH, PolyUsPlayStream, polyUsStreamKeyFromEnv } from "../src/sportsVenues/polyUsStream";
import type { Game, SideQuote, Venue, VenueListing } from "../src/sportsVenues/types";

const T0 = Date.parse("2026-11-10T00:30:00Z");
const KEY = "nba:CLE:CHA:2026-11-09";
const SLUG = "aec-nba-cle-cha-2026-11-09";
const S = 1000;
const none: SideQuote = { bidCents: 0, askCents: 0, bidQty: 0, askQty: 0 };
const listing = (venue: Venue, id: string, feeTheta: number): VenueListing => ({ venue, id, away: none, home: none, feeTheta, awayName: "Cavaliers", homeName: "Hornets" });
const GAME: Game = {
  key: KEY,
  league: "nba",
  awayCode: "CLE",
  homeCode: "CHA",
  awayName: "Cleveland Cavaliers",
  homeName: "Charlotte Hornets",
  startsAt: new Date(T0).toISOString(),
  startSource: "venue",
  listings: [listing("kalshi", "KXNBAGAME-26NOV09CLECHA-CLE|KXNBAGAME-26NOV09CLECHA-CHA", 0.07), listing("polymarket_us", SLUG, 0.095), listing("novig", "nv-1", 0.06), listing("prophetx", "17:219", 0)],
};
/** the market as the venue lists it: Cleveland, the away club, is its long side */
const MARKET = { slug: SLUG, sportsMarketType: "nba_full_game_winner", feeCoefficient: 0.095, gameStartTime: GAME.startsAt, marketSides: [{ long: true, team: { abbreviation: "cle" }, description: "Cavaliers" }, { long: false, team: { abbreviation: "cha" }, description: "Hornets" }] };

// a key as the venue's developer page shows one: an id, and base64 whose first 32 bytes are the Ed25519 seed
const ED = generateKeyPairSync("ed25519");
const KEY_ID = "0b7c2d1e-key-id-of-the-test";
const SECRET = Buffer.concat([Buffer.from(String(ED.privateKey.export({ format: "jwk" }).d), "base64url"), Buffer.from(String(ED.publicKey.export({ format: "jwk" }).x), "base64url")]).toString("base64");
const SIGNER = polyUsSignerFromSecret(KEY_ID, SECRET);

const tmp = (name: string): string => mkdtempSync(join(tmpdir(), `sv-polyus-${name}-`));
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const until = async (what: string, ok: () => boolean, ms = 5000): Promise<void> => {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};
const level = (px: string, qty: string): { px: { value: string; currency: string }; qty: string } => ({ px: { value: px, currency: "USD" }, qty });
const iso = (ms: number): string => new Date(ms).toISOString();

/** Everything a source hands on, in the order it came. */
function catcher(): PlaySink & { got: unknown[][] } {
  const got: unknown[][] = [];
  return {
    got,
    quote: (venue, key, side, _ms, venueMs, quote) => void got.push(["q", venue, key, side, venueMs, quote.bidCents, quote.bidQty, quote.askCents, quote.askQty]),
    read: (venue, key, _ms, _rtMs, how) => void got.push(["k", venue, key, how]),
    trade: (venue, key, side, ms, priceCents, qty, buy) => void got.push(["t", venue, key, side, ms, priceCents, qty, buy]),
    hole: (venue, key, _ms, why) => void got.push(["h", venue, key, why]),
    score: () => {},
  };
}

/**
 * The venue's stream, stood in for: what each handshake carried, what was asked for (the books
 * in `asked`, the trades in `askedTrades`, and every request's id in the order they came in
 * `order`), and the sockets to speak through.
 */
async function standIn(): Promise<{ url: string; handshakes: Array<{ path: string; headers: IncomingHttpHeaders }>; asked: any[]; askedTrades: any[]; order: string[]; sockets: any[]; refuse: boolean; say: (frame: object) => void; close: () => Promise<void> }> {
  const self = { url: "", handshakes: [] as Array<{ path: string; headers: IncomingHttpHeaders }>, asked: [] as any[], askedTrades: [] as any[], order: [] as string[], sockets: [] as any[], refuse: false, say: (_: object): void => {}, close: async (): Promise<void> => {} };
  const wss = new WebSocketServer({
    port: 0,
    host: "127.0.0.1",
    verifyClient: (info: { req: { url: string; headers: IncomingHttpHeaders } }, done: (ok: boolean, code?: number, words?: string) => void) => {
      self.handshakes.push({ path: info.req.url, headers: info.req.headers });
      if (self.refuse) done(false, 401, "Unauthorized");
      else done(true);
    },
  });
  await new Promise<void>((r) => wss.on("listening", () => r()));
  wss.on("connection", (ws: any) => {
    self.sockets.push(ws);
    ws.on("message", (raw: Buffer) => {
      const frame = JSON.parse(String(raw));
      self.order.push(String(frame?.subscribe?.requestId));
      (frame?.subscribe?.subscriptionType === "SUBSCRIPTION_TYPE_TRADE" ? self.askedTrades : self.asked).push(frame);
    });
  });
  self.url = `ws://127.0.0.1:${(wss.address() as { port: number }).port}`;
  self.say = (frame) => self.sockets[self.sockets.length - 1].send(JSON.stringify(frame));
  self.close = async () => {
    for (const ws of self.sockets) ws.terminate();
    await new Promise<void>((r) => wss.close(() => r()));
  };
  return self;
}

/** The venue's public address, stood in for: the copy of the book it hands out, 24 bid and 26 offered until a test says otherwise. */
function publicBook(): { fetchImpl: typeof fetch; asked: string[]; book: object } {
  const self = {
    asked: [] as string[],
    book: { bids: [level("0.24", "100")], offers: [level("0.26", "200")], transactTime: "2026-11-10T00:31:00.250Z" } as object,
    fetchImpl: (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      self.asked.push(`${url.pathname}${url.search}`);
      if (url.pathname === "/v1/events") return json({ events: [{ startTime: GAME.startsAt, markets: [MARKET] }] });
      if (url.pathname.endsWith("/book")) return json({ marketData: self.book });
      return json({}, 404);
    }) as typeof fetch,
  };
  return self;
}
const books = (asked: string[]): number => asked.filter((a) => a.endsWith("/book")).length;

test("the stream's key from the environment: both halves or none, the off switch, and a secret that cannot be read said without any of it", () => {
  assert.deepEqual(polyUsStreamKeyFromEnv({}), { signer: null, problem: null });
  const both = polyUsStreamKeyFromEnv({ POLYMARKET_US_KEY_ID: ` ${KEY_ID} `, POLYMARKET_US_SECRET_KEY: `${SECRET}\n` });
  assert.deepEqual([both.signer?.keyId, both.problem], [KEY_ID, null]);
  // the names the venue's own SDK reads
  assert.equal(polyUsStreamKeyFromEnv({ POLYMARKET_KEY_ID: KEY_ID, POLYMARKET_SECRET_KEY: SECRET }).signer?.keyId, KEY_ID);
  assert.deepEqual(polyUsStreamKeyFromEnv({ POLYMARKET_US_KEY_ID: KEY_ID, POLYMARKET_US_SECRET_KEY: SECRET, SPORTS_PLAY_POLY_STREAM: "off" }), { signer: null, problem: "switched off (SPORTS_PLAY_POLY_STREAM)" });
  assert.deepEqual(polyUsStreamKeyFromEnv({ POLYMARKET_US_KEY_ID: KEY_ID }), { signer: null, problem: "POLYMARKET_US_SECRET_KEY is not set: the stream needs both" });
  assert.deepEqual(polyUsStreamKeyFromEnv({ POLYMARKET_US_SECRET_KEY: SECRET }), { signer: null, problem: "POLYMARKET_US_KEY_ID is not set: the stream needs both" });
  const pasted = "not base64 at all: a secret pasted with its label!";
  const bad = polyUsStreamKeyFromEnv({ POLYMARKET_US_KEY_ID: KEY_ID, POLYMARKET_US_SECRET_KEY: pasted });
  assert.deepEqual([bad.signer, bad.problem], [null, "the key could not be read (the secret is not base64)"]);
  const cut = polyUsStreamKeyFromEnv({ POLYMARKET_US_KEY_ID: KEY_ID, POLYMARKET_US_SECRET_KEY: SECRET.slice(0, 20) });
  assert.match(String(cut.problem), /^the key could not be read \(the secret decodes to 15 bytes; 32 or more are needed\)$/);
  assert.ok(!String(cut.problem).includes(SECRET.slice(0, 20)));

  // the service's settings carry it to the recorder
  const set = playFromEnv({ POLYMARKET_US_KEY_ID: KEY_ID, POLYMARKET_US_SECRET_KEY: SECRET })!;
  assert.deepEqual([set.polyUs?.signer?.keyId, set.polyUs?.problem], [KEY_ID, null]);
  assert.deepEqual(playFromEnv({})!.polyUs, { signer: null, problem: null });

  // with no key the venue is read as it was, and the health says why there is no stream
  const plain = new PolyUsPlay({});
  assert.equal(plain.health().stream, "off: no Polymarket US key (POLYMARKET_US_KEY_ID and POLYMARKET_US_SECRET_KEY)");
  assert.deepEqual([plain.streaming, plain.asks(KEY, "away"), plain.health().everySec], [false, null, 30]);
  assert.equal(new PolyUsPlay({ keyProblem: bad.problem }).health().stream, "off: the key could not be read (the secret is not base64)");
});

test("with a key: one signed handshake, the game's market asked for, the stream's book written for both clubs with the venue's own time, a line a second, and the public address asked only every 30 seconds to check the stream by", async () => {
  const venue = await standIn();
  const pub = publicBook();
  let now = T0 + 60 * S;
  const lines: string[] = [];
  const src = new PolyUsPlay({ fetchImpl: pub.fetchImpl, now: () => now, signer: SIGNER, log: (l) => void lines.push(l), stream: { url: venue.url, backoffMs: [60_000] } });
  const sink = catcher();
  try {
    src.watch([GAME]);
    src.start(sink);
    await until("the subscription", () => venue.asked.length === 1);

    // ---- the handshake: the path, the key's id, the time, and a signature of `time + GET + path` the key's public half accepts
    assert.equal(venue.handshakes.length, 1);
    const h = venue.handshakes[0];
    assert.equal(h.path, "/v1/ws/markets");
    assert.deepEqual([h.headers["x-pm-access-key"], h.headers["x-pm-timestamp"]], [KEY_ID, String(now)]);
    assert.equal(verify(null, Buffer.from(`${now}GET/v1/ws/markets`, "utf8"), ED.publicKey, Buffer.from(String(h.headers["x-pm-signature"]), "base64")), true);
    // ---- what is asked for: the whole book of the game's market, and nothing else
    assert.deepEqual(venue.asked, [{ subscribe: { requestId: "play-1-1", subscriptionType: "SUBSCRIPTION_TYPE_MARKET_DATA", marketSlugs: [SLUG] } }]);

    // until the stream has sent the game's book, the public copy is what there is
    await until("the first pass", () => src.health().passes === 1);
    assert.deepEqual(sink.got, [
      ["q", "polymarket_us", KEY, "away", T0 + 60_250, 24, 100, 26, 200],
      ["q", "polymarket_us", KEY, "home", T0 + 60_250, 74, 200, 76, 100],
      ["k", "polymarket_us", KEY, "p"],
    ]);
    assert.equal(src.asks(KEY, "away"), null);
    sink.got.length = 0;

    // ---- a book from the stream: Cleveland 40 bid for 300 and 42 offered for 150, more behind both
    venue.say({ marketData: { marketSlug: SLUG, bids: [level("0.40", "300"), level("0.39", "500")], offers: [level("0.42", "150"), level("0.43", "400"), level("0.45", "1000")], state: "MARKET_STATE_OPEN", transactTime: iso(T0 + 61_250) } });
    await until("the stream's book", () => sink.got.filter((g) => g[0] === "q").length === 2);
    assert.deepEqual(sink.got.filter((g) => g[0] === "q"), [
      ["q", "polymarket_us", KEY, "away", T0 + 61_250, 40, 300, 42, 150],
      // Charlotte is a dollar less Cleveland: bid 100 - 42 for the 150 offered there, offered at 100 - 40 for the 300 bid there
      ["q", "polymarket_us", KEY, "home", T0 + 61_250, 58, 150, 60, 300],
    ]);
    // the offers from the best up: Cleveland's are the market's offers; Charlotte's are a dollar less each bid
    assert.deepEqual(src.asks(KEY, "away"), [{ askCents: 42, qty: 150 }, { askCents: 43, qty: 400 }, { askCents: 45, qty: 1000 }]);
    assert.deepEqual(src.asks(KEY, "home"), [{ askCents: 60, qty: 300 }, { askCents: 61, qty: 500 }]);
    assert.deepEqual(src.asks(KEY, "away", 2), [{ askCents: 42, qty: 150 }, { askCents: 43, qty: 400 }]);
    assert.equal(src.asks("nba:BOS:NYK:2026-11-09", "away"), null);
    assert.equal(src.streaming, true);

    // a line a second that the stream was being heard, so that a quiet book is not taken for one not read
    await until("a line that it was being heard", () => sink.got.some((g) => g[0] === "k"), 3000);
    assert.deepEqual(sink.got.find((g) => g[0] === "k"), ["k", "polymarket_us", KEY, "s"]);

    // ---- the same in the other spelling one page of the documents shows; a heartbeat; a market that was not asked for
    sink.got.length = 0;
    venue.say({ heartbeat: {} });
    venue.say({ marketData: { marketSlug: "aec-nba-bos-nyk-2026-11-09", bids: [level("0.10", "5")], offers: [level("0.90", "5")], state: "MARKET_STATE_OPEN" } });
    venue.say({ market_data: { market_slug: SLUG, bids: [level("0.41", "100")], offers: [level("0.42", "150")], state: "MARKET_STATE_OPEN", transact_time: iso(T0 + 62_500) } });
    await until("the second book", () => sink.got.filter((g) => g[0] === "q").length === 2);
    assert.deepEqual(sink.got.filter((g) => g[0] === "q"), [
      ["q", "polymarket_us", KEY, "away", T0 + 62_500, 41, 100, 42, 150],
      ["q", "polymarket_us", KEY, "home", T0 + 62_500, 58, 150, 59, 100],
    ]);

    // ---- while the stream holds the game its book is the stream's. The public copy was read once before; in 35
    // seconds of passes it is read once more, at 30, to check the stream by. It is the older of the two (its own
    // time is a quarter second past the minute, the stream's two and a half): nothing is wrong, and none of it is written
    assert.equal(books(pub.asked), 1);
    for (let i = 0; i < 7; i += 1) {
      now += 5 * S;
      venue.say({ heartbeat: {} });
      await until("the heartbeat", () => (src.health().stream as { heartbeats: number }).heartbeats === i + 2);
      await src.once();
      assert.equal(books(pub.asked), i < 5 ? 1 : 2);
    }
    assert.equal(pub.asked[pub.asked.length - 1], `/v1/markets/${SLUG}/book`);
    assert.equal(pub.asked.filter((a) => a.startsWith("/v1/events")).length, 1);
    assert.deepEqual(sink.got.filter((g) => g[0] === "h" || g[3] === "p" || g[5] === 24), []);

    // ---- a market that is not open has no offer to take: both clubs are written with no price, and no offers are handed on
    sink.got.length = 0;
    venue.say({ marketData: { marketSlug: SLUG, bids: [level("0.41", "100")], offers: [level("0.42", "150")], state: "MARKET_STATE_SUSPENDED", transactTime: iso(now) } });
    await until("the suspended book", () => sink.got.filter((g) => g[0] === "q").length === 2);
    assert.deepEqual(sink.got.filter((g) => g[0] === "q"), [
      ["q", "polymarket_us", KEY, "away", 0, 0, 0, 0, 0],
      ["q", "polymarket_us", KEY, "home", 0, 0, 0, 0, 0],
    ]);
    assert.equal(src.asks(KEY, "away"), null);

    const health = src.health();
    const stream = health.stream as Record<string, unknown>;
    assert.deepEqual(
      [stream.state, stream.watching, stream.booksHeld, stream.connects, stream.books, stream.heartbeats, stream.errors, stream.holes, stream.booksNotAskedFor, stream.otherFrames],
      ["live", 1, 1, 1, 3, 8, 0, 0, 1, 0],
    );
    assert.deepEqual([health.booksPolled, health.streamBooks, health.booksOfMarketsNotOpen], [1, 3, 1]);
    assert.deepEqual(health.streamChecks, { againstThePublicCopy: 1, noTimeToCompare: 0, foundBehind: 0 });
    assert.equal(health.feed, "Polymarket US's stream, checked against its public copy every 30s; its public book, a copy up to 30s old, every 30s for a game the stream is not holding");
    assert.deepEqual(lines, ["[sports-venues] play record, Polymarket US's stream: open, 1 market asked for"]);

    // ---- the game is no longer watched: the connection is closed, with no hole said of a game that is not read
    sink.got.length = 0;
    src.watch([]);
    await until("the venue's side to see it closed", () => venue.sockets[0].readyState === 3);
    assert.equal((src.health().stream as { state: string }).state, "idle: no game to watch");
    assert.deepEqual(sink.got.filter((g) => g[0] === "h"), []);
  } finally {
    src.stop();
    await venue.close();
  }
});

test("the venue closes the stream: a hole, the public copy again and no more often than every 30 seconds, then the stream opened and asked again and its book taken up", async () => {
  const venue = await standIn();
  const pub = publicBook();
  let now = T0 + 60 * S;
  const lines: string[] = [];
  const src = new PolyUsPlay({ fetchImpl: pub.fetchImpl, now: () => now, signer: SIGNER, log: (l) => void lines.push(l), marketOf: (key) => (key === KEY ? (MARKET as never) : null), stream: { url: venue.url, backoffMs: [300] } });
  const sink = catcher();
  try {
    src.watch([GAME]);
    src.start(sink);
    await until("the subscription", () => venue.asked.length === 1);
    await until("the first pass", () => src.health().passes === 1);
    // the host had the market already: it was not looked up
    assert.deepEqual(pub.asked, [`/v1/markets/${SLUG}/book`]);
    venue.say({ marketData: { marketSlug: SLUG, bids: [level("0.40", "300")], offers: [level("0.42", "150")], state: "MARKET_STATE_OPEN", transactTime: iso(now) } });
    await until("the stream's book", () => src.asks(KEY, "away") !== null);
    sink.got.length = 0;

    // ---- the venue closes it
    venue.sockets[0].close();
    await until("the hole", () => sink.got.some((g) => g[0] === "h"));
    assert.deepEqual(sink.got, [["h", "polymarket_us", KEY, "the venue closed the stream"]]);
    assert.deepEqual([src.streaming, src.asks(KEY, "away")], [false, null]);
    const down = src.health().stream as Record<string, unknown>;
    assert.deepEqual([down.state, down.booksHeld, down.holes, down.lastError], ["connecting", 0, 1, "the venue closed the stream"]);

    // ten seconds after the public copy was last read: not read again
    sink.got.length = 0;
    now += 10 * S;
    await src.once();
    assert.deepEqual([books(pub.asked), sink.got], [1, []]);
    // thirty: read, and written as a read that was asked for
    now += 20 * S;
    await src.once();
    assert.equal(books(pub.asked), 2);
    assert.deepEqual(sink.got, [
      ["q", "polymarket_us", KEY, "away", T0 + 60_250, 24, 100, 26, 200],
      ["q", "polymarket_us", KEY, "home", T0 + 60_250, 74, 200, 76, 100],
      ["k", "polymarket_us", KEY, "p"],
    ]);

    // ---- opened again after the wait, and the market asked for again
    await until("the second subscription", () => venue.asked.length === 2);
    assert.deepEqual(venue.asked[1], { subscribe: { requestId: "play-2-2", subscriptionType: "SUBSCRIPTION_TYPE_MARKET_DATA", marketSlugs: [SLUG] } });
    assert.equal(venue.handshakes.length, 2);
    assert.equal(venue.handshakes[1].headers["x-pm-timestamp"], String(now));
    // open, and the game's book not sent yet: nothing is handed on as the stream's
    assert.equal(src.asks(KEY, "away"), null);
    sink.got.length = 0;
    venue.say({ marketData: { marketSlug: SLUG, bids: [level("0.44", "50")], offers: [level("0.46", "70")], state: "MARKET_STATE_OPEN", transactTime: iso(now) } });
    await until("the book after the stream came back", () => sink.got.filter((g) => g[0] === "q").length === 2);
    assert.deepEqual(sink.got.filter((g) => g[0] === "q")[0], ["q", "polymarket_us", KEY, "away", now, 44, 50, 46, 70]);
    assert.deepEqual(src.asks(KEY, "away"), [{ askCents: 46, qty: 70 }]);
    assert.deepEqual(lines, [
      "[sports-venues] play record, Polymarket US's stream: open, 1 market asked for",
      "[sports-venues] play record, Polymarket US's stream: the venue closed the stream; again in 0s",
      "[sports-venues] play record, Polymarket US's stream: open, 1 market asked for",
    ]);
  } finally {
    src.stop();
    await venue.close();
  }
});

test("a stream that is open and behind: the venue numbers nothing it sends, so its book is checked against the public copy, and when that old copy is the later of the two the stream is dropped and the copy written", async () => {
  const venue = await standIn();
  const pub = publicBook();
  let now = T0 + 60 * S;
  const lines: string[] = [];
  const src = new PolyUsPlay({ fetchImpl: pub.fetchImpl, now: () => now, signer: SIGNER, log: (l) => void lines.push(l), marketOf: () => MARKET as never, stream: { url: venue.url, backoffMs: [60_000] } });
  const sink = catcher();
  const checks = (): unknown => src.health().streamChecks;
  try {
    src.watch([GAME]);
    src.start(sink);
    await until("the subscription", () => venue.asked.length === 1);
    await until("the first pass", () => src.health().passes === 1);
    // the stream's book: 40 bid, 42 offered, as of a second past the minute
    venue.say({ marketData: { marketSlug: SLUG, bids: [level("0.40", "300")], offers: [level("0.42", "150")], state: "MARKET_STATE_OPEN", transactTime: iso(T0 + 61 * S) } });
    await until("the stream's book", () => src.asks(KEY, "away") !== null);
    sink.got.length = 0;
    const wrote = (): unknown[][] => sink.got.filter((g) => g[0] !== "k" || g[3] !== "s");
    // this machine's clock is moved on, and the venue's side heard from at the new time: the stream is up throughout
    let beats = 0;
    const at = async (sec: number): Promise<void> => {
      now = T0 + sec * S;
      beats += 1;
      venue.say({ heartbeat: {} });
      await until("the heartbeat", () => (src.health().stream as { heartbeats: number }).heartbeats === beats);
    };

    // 31 seconds on the public copy is at other prices as of three seconds ago: a change that new may still be on
    // its way down the stream
    await at(91);
    pub.book = { bids: [level("0.45", "80")], offers: [level("0.47", "90")], transactTime: iso(T0 + 88 * S) };
    await src.once();
    assert.deepEqual([checks(), wrote(), src.streaming], [{ againstThePublicCopy: 1, noTimeToCompare: 0, foundBehind: 0 }, [], true]);
    // a later copy at the stream's own prices: whatever changed, no wrong price was handed on
    await at(122);
    pub.book = { bids: [level("0.40", "10")], offers: [level("0.42", "10")], transactTime: iso(T0 + 100 * S) };
    await src.once();
    assert.deepEqual([checks(), wrote()], [{ againstThePublicCopy: 2, noTimeToCompare: 0, foundBehind: 0 }, []]);
    // a copy with no time of its own: nothing can be said, and that is counted
    await at(153);
    pub.book = { bids: [level("0.45", "80")], offers: [level("0.47", "90")] };
    await src.once();
    assert.deepEqual([checks(), wrote()], [{ againstThePublicCopy: 3, noTimeToCompare: 1, foundBehind: 0 }, []]);

    // the copy is at 45 and 47 as of 1:40 past the start; the stream still holds 40 and 42 as of 1:01, and it is now
    // 3:04. The stream has had 84 seconds to send that change and has not: its book is 39 seconds behind a copy
    // that is itself old. It is dropped (a hole), and the copy is what is written
    await at(184);
    pub.book = { bids: [level("0.45", "80")], offers: [level("0.47", "90")], transactTime: iso(T0 + 100 * S) };
    await src.once();
    const why = `its book of ${SLUG} was 39s behind the venue's public copy`;
    assert.deepEqual(wrote(), [
      ["h", "polymarket_us", KEY, why],
      ["q", "polymarket_us", KEY, "away", T0 + 100 * S, 45, 80, 47, 90],
      ["q", "polymarket_us", KEY, "home", T0 + 100 * S, 53, 90, 55, 80],
      ["k", "polymarket_us", KEY, "p"],
    ]);
    assert.deepEqual(checks(), { againstThePublicCopy: 4, noTimeToCompare: 1, foundBehind: 1 });
    const stream = src.health().stream as Record<string, unknown>;
    assert.deepEqual([stream.state, stream.distrusted, stream.booksHeld, stream.lastError, src.streaming, src.asks(KEY, "away")], ["connecting", 1, 0, why, false, null]);
    assert.equal(lines[lines.length - 1], `[sports-venues] play record, Polymarket US's stream: ${why}; again in 60s`);
  } finally {
    src.stop();
    await venue.close();
  }
});

test("a key the venue refuses: said in words that carry none of the key, the game read the old way meanwhile, and the stream taken up when the venue lets it in", async () => {
  const venue = await standIn();
  venue.refuse = true;
  const pub = publicBook();
  const now = T0 + 60 * S;
  const lines: string[] = [];
  const src = new PolyUsPlay({ fetchImpl: pub.fetchImpl, now: () => now, signer: SIGNER, log: (l) => void lines.push(l), stream: { url: venue.url, refusedMs: 100 } });
  const sink = catcher();
  try {
    src.watch([GAME]);
    src.start(sink);
    await until("the refusal", () => (src.health().stream as { state: string }).state === "refused");
    await until("the first pass", () => src.health().passes === 1);
    const stream = src.health().stream as Record<string, unknown>;
    assert.equal(stream.lastError, "the venue refused the handshake (401): the key is not accepted, or this machine's clock is more than 30 seconds off");
    assert.deepEqual([src.streaming, stream.booksHeld], [false, 0]);
    // the game is read as it would be with no key
    assert.deepEqual(sink.got, [
      ["q", "polymarket_us", KEY, "away", T0 + 60_250, 24, 100, 26, 200],
      ["q", "polymarket_us", KEY, "home", T0 + 60_250, 74, 200, 76, 100],
      ["k", "polymarket_us", KEY, "p"],
    ]);
    // said once, not at every try
    await until("a second try", () => venue.handshakes.length >= 3);
    assert.deepEqual(lines, ["[sports-venues] play record, Polymarket US's stream: the venue refused the handshake (401): the key is not accepted, or this machine's clock is more than 30 seconds off; again in 0s"]);

    venue.refuse = false;
    await until("the stream", () => (src.health().stream as { state: string }).state === "live");
    assert.equal((src.health().stream as { lastError?: string }).lastError, undefined);

    // nothing said anywhere holds the key's id, its secret, or a signature made with it
    const said = `${lines.join("\n")}\n${JSON.stringify(src.health())}`;
    for (const part of [KEY_ID, SECRET, SECRET.slice(0, 12), ...venue.handshakes.map((h) => String(h.headers["x-pm-signature"]))]) assert.ok(!said.includes(part));
  } finally {
    src.stop();
    await venue.close();
  }
});

test("a stream of more markets than the venue takes in one subscription asks in parts, an error the venue answers is said, and a silent connection is dropped", async () => {
  const venue = await standIn();
  let now = T0;
  const holes: string[] = [];
  const got: string[] = [];
  const stream = new PolyUsPlayStream({ signer: SIGNER, now: () => now, log: () => {}, url: venue.url, backoffMs: [60_000], silenceMs: 45_000, pingMs: 300, onBook: (slug) => void got.push(slug), onHole: (why) => void holes.push(why) });
  try {
    const slugs = Array.from({ length: POLY_US_STREAM_BATCH + 20 }, (_, i) => `aec-nba-m-${i}`);
    stream.watch(slugs);
    await until("both parts", () => venue.asked.length === 2);
    assert.deepEqual(venue.asked.map((a) => [a.subscribe.requestId, a.subscribe.marketSlugs.length]), [["play-1-1", 100], ["play-1-2", 20]]);
    // one more market later: only that one is asked for
    stream.watch([...slugs, "aec-nba-late"]);
    await until("the third", () => venue.asked.length === 3);
    assert.deepEqual(venue.asked[2].subscribe.marketSlugs, ["aec-nba-late"]);

    venue.say({ error: { code: "INVALID_ARGUMENT", message: "unknown market slug aec-nba-late" } });
    await until("the error", () => stream.status().errors === 1);
    assert.match(String(stream.status().lastError), /^the venue answered a subscription with an error: .*unknown market slug aec-nba-late/);
    assert.equal(stream.live, true);

    // a frame that is none of a book, a heartbeat or an error is counted with the names at its top, so that what
    // the venue sends and this does not read can be seen from the service's health
    venue.say({ subscribed: { requestId: "play-1-1" }, requestId: "play-1-1" });
    venue.say({ marketData: { marketSlug: "aec-nba-m-3", bids: [], offers: [level("0.50", "10")] } });
    await until("a book", () => got.length === 1);
    assert.deepEqual([stream.status().otherFrames, stream.status().lastOtherFrame], [1, "subscribed, requestId"]);
    assert.deepEqual([got, stream.book("aec-nba-m-3")?.book.offers?.length, stream.book("aec-nba-m-4")], [["aec-nba-m-3"], 1, null]);

    // nothing heard for longer than the silence allowed (this machine's clock runs on a minute; the venue's side
    // answers no ping in that time): what is held is no longer the book, and the connection is dropped
    now += 60 * S;
    // (until it is dropped the market is still the stream's to speak for: it is not read the old way ahead of the hole)
    assert.deepEqual([stream.live, stream.book("aec-nba-m-3"), stream.holding("aec-nba-m-3"), stream.status().state], [false, null, true, "silent"]);
    await until("the drop", () => holes.length === 1, 3000);
    assert.deepEqual(holes, ["nothing heard for 60s"]);
    assert.deepEqual([stream.status().state, stream.holding("aec-nba-m-3")], ["connecting", false]);
  } finally {
    stream.stop();
    await venue.close();
  }
});

function handSource(): PlaySource & { sink: PlaySink | null } {
  const self = { what: "novig" as const, sink: null as PlaySink | null, watch() {}, start(sink: PlaySink) { self.sink = sink; }, stop() {}, health: () => ({ feed: "by hand" }) };
  return self;
}

test("the recorder with the stream: Polymarket US counts as a venue read by stream, and a price left behind on it is sent with what its book holds below the best offer", async () => {
  const venue = await standIn();
  const pub = publicBook();
  const dir = tmp("recorder");
  let now = T0 + 10 * S;
  const hand = handSource();
  const poly = new PolyUsPlay({ fetchImpl: pub.fetchImpl, now: () => now, signer: SIGNER, log: () => {}, marketOf: () => MARKET as never, stream: { url: venue.url, backoffMs: [60_000] } });
  const rec = new PlayRecorder({ dir, now: () => now, log: () => {}, sources: [hand, poly], live: true });
  const events: LiveEvent[] = [];
  rec.live!.listen((e) => void events.push(e));
  try {
    rec.watch([GAME], now);
    rec.start();
    await until("the subscription", () => venue.asked.length === 1);
    // Cleveland on Polymarket US: 49 bid; 51 offered for 1,000, 52 for 2,000, 56 for 5,000
    const stamp = now - 40;
    venue.say({ marketData: { marketSlug: SLUG, bids: [level("0.49", "4000")], offers: [level("0.51", "1000"), level("0.52", "2000"), level("0.56", "5000")], state: "MARKET_STATE_OPEN", transactTime: iso(stamp) } });
    const polyNow = (): { how: string; counted: boolean } | undefined => (rec.live!.board()[0]?.venues as Array<{ venue: Venue; how: string; counted: boolean }> | undefined)?.find((v) => v.venue === "polymarket_us");
    // two of its lines a second, and it counts: read by stream
    await until("Polymarket US to count", () => polyNow()?.counted === true, 6000);
    assert.equal(polyNow()?.how, "stream");

    // the other three at 55 bid, 57 offered: the middle of them is 56
    for (const sec of [11, 12]) {
      now = T0 + sec * S;
      for (const v of ["kalshi", "novig", "prophetx"] as Venue[]) {
        hand.sink!.quote(v, KEY, "away", now, 0, { bidCents: 55, bidQty: 100, askCents: 57, askQty: 100 });
        hand.sink!.quote(v, KEY, "home", now, 0, { bidCents: 43, bidQty: 100, askCents: 45, askQty: 100 });
        hand.sink!.read(v, KEY, now, 20, "p");
      }
      await new Promise((r) => setTimeout(r, 1100));
    }
    const signals = events.filter((e): e is LiveSignal => e.type === "signal");
    // Polymarket US charges 9.5% of p(1-p), counted up to the hundredth of a cent: at 51, 0.095 x 51 x 49 / 100 =
    // 2.374, so 2.38 and a contract costs 53.38; at 52, 0.095 x 52 x 48 / 100 = 2.371, so 2.38 and 54.38; at 56 it
    // costs more than the middle of 56 and is left. 3,000 contracts at (1,000 x 53.38 + 2,000 x 54.38) / 3,000 =
    // 54.05 each, and under the middle by 1,000 x 2.62 + 2,000 x 1.62 = 5,860 cents: $58.60
    assert.deepEqual(signals.map((e) => [e.venue, e.side, e.take]), [["polymarket_us", "away", { contracts: 3_000, toAskCents: 52, avgCostCents: 54.05, usd: 58.6, levels: 2, depth: "book" }]]);
    rec.stop();
    // on file: the stream's book with the venue's own time beside the time it arrived here
    const text = readFileSync(join(dir, "nba_CLE_CHA_2026-11-09.play.jsonl"), "utf8");
    assert.ok(text.includes(`["q","p","a",${T0 + 10 * S},${stamp},4900,400000,5100,100000]`), text.slice(0, 600));
  } finally {
    rec.stop();
    await venue.close();
  }
});

test("a venue whose stream dropped does not count on the strength of the stream's last second: after the hole its first read the old way sends nothing, its second does", () => {
  let now = T0 + 10 * S;
  const hand = handSource();
  const rec = new PlayRecorder({ dir: tmp("fallback"), now: () => now, log: () => {}, sources: [hand], live: { tradable: ["kalshi", "polymarket_us"], minUsd: 0 } });
  const events: LiveEvent[] = [];
  rec.live!.listen((e) => void events.push(e));
  rec.watch([GAME], now);
  rec.start();
  const sink = hand.sink as PlaySink;
  const say = (v: Venue, bid: number, how: "p" | "s"): void => {
    sink.quote(v, KEY, "away", now, 0, { bidCents: bid, bidQty: 500, askCents: bid + 2, askQty: 500 });
    sink.quote(v, KEY, "home", now, 0, { bidCents: 98 - bid, bidQty: 500, askCents: 100 - bid, askQty: 500 });
    sink.read(v, KEY, now, 0, how);
  };
  const signals = (): string[] => events.filter((e): e is LiveSignal => e.type === "signal").map((e) => `${e.venue} ${e.side}`);
  // all four at 55 bid and 57 offered, Polymarket US heard on its stream
  for (const sec of [10, 11, 12]) {
    now = T0 + sec * S;
    for (const v of ["kalshi", "novig", "prophetx"] as Venue[]) say(v, 55, "p");
    say("polymarket_us", 55, "s");
  }
  assert.deepEqual(signals(), []);
  // its stream drops, and a second later its public copy is read: a book from up to 30 seconds ago, 49 bid and 51
  // offered, five cents under the others. Nobody can take 51: it is not sent
  now = T0 + 12_500;
  sink.hole("polymarket_us", KEY, now, "the venue closed the stream");
  now = T0 + 13 * S;
  for (const v of ["kalshi", "novig", "prophetx"] as Venue[]) say(v, 55, "p");
  say("polymarket_us", 49, "p");
  assert.deepEqual(signals(), []);
  // read that way again a second later (its book as it stands, switched on to be read that often): now it counts
  now = T0 + 14 * S;
  for (const v of ["kalshi", "novig", "prophetx"] as Venue[]) say(v, 55, "p");
  say("polymarket_us", 49, "p");
  assert.deepEqual(signals(), ["polymarket_us away"]);
  rec.stop();
});

// ---------------------------------------------------------------------------
// the time ahead (playRecorder.ts): a game still hours from its start
// ---------------------------------------------------------------------------

const AHEAD_KEY = "nba:BOS:NYK:2026-11-10";
const AHEAD_SLUG = "aec-nba-bos-nyk-2026-11-10";
const LATER_KEY = "nba:LAL:DEN:2026-11-10";
const LATER_SLUG = "aec-nba-lal-den-2026-11-10";
const aheadGame = (key: string, slug: string, away: string, home: string, startMs: number): Game => ({ ...GAME, key, awayCode: away, homeCode: home, startsAt: new Date(startMs).toISOString(), listings: [listing("polymarket_us", slug, 0.095)] });
const AHEAD_GAME = aheadGame(AHEAD_KEY, AHEAD_SLUG, "BOS", "NYK", T0 + 20 * 3_600_000);
const LATER_GAME = aheadGame(LATER_KEY, LATER_SLUG, "LAL", "DEN", T0 + 22 * 3_600_000);
const marketOf = (slug: string, away: string, home: string) => ({ ...MARKET, slug, marketSides: [{ long: true, team: { abbreviation: away }, description: away }, { long: false, team: { abbreviation: home }, description: home }] });
/** the markets as the host that reads the board has looked them up */
const KNOWN: Record<string, ReturnType<typeof marketOf>> = { [KEY]: MARKET as ReturnType<typeof marketOf>, [AHEAD_KEY]: marketOf(AHEAD_SLUG, "bos", "nyk"), [LATER_KEY]: marketOf(LATER_SLUG, "lal", "den") };

test("a game ahead with no stream: the public address is asked for one such game at a time and no more than once in five seconds, each game once a minute, after the games being played, and a refusal slows these reads alone", async () => {
  const asked: string[] = [];
  let refuse = "";
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    asked.push(url.pathname);
    if (refuse && url.pathname.includes(refuse)) return json({ error: "too many requests" }, 429);
    if (url.pathname.endsWith("/book")) return json({ marketData: { bids: [level("0.24", "100")], offers: [level("0.26", "200")], transactTime: "2026-11-10T00:31:00.250Z" } });
    return json({}, 404);
  }) as typeof fetch;
  let now = T0 + 60 * S;
  // a game whose market the host has not found is not looked up here: the lookup is a megabyte, and the host's to make
  const unknown = aheadGame("nba:MIA:ORL:2026-11-10", "aec-nba-mia-orl-2026-11-10", "MIA", "ORL", T0 + 23 * 3_600_000);
  const src = new PolyUsPlay({ fetchImpl, now: () => now, marketOf: (key) => KNOWN[key] ?? null });
  const sink = catcher();
  src.watch([GAME], [AHEAD_GAME, LATER_GAME, unknown]);
  const pass = async (afterMs: number, reads: string[]): Promise<void> => {
    now += afterMs;
    const before = asked.length;
    await src.once();
    await until(`${reads.length} reads`, () => asked.length >= before + reads.length);
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(asked.slice(before), reads.map((slug) => `/v1/markets/${slug}/book`));
  };
  src.start(sink);
  await until("the first pass and the read ahead it started", () => src.health().passes === 1 && asked.length === 2);
  src.stop();
  // the game being played first, then one game ahead: the one soonest given
  assert.deepEqual(asked, [`/v1/markets/${SLUG}/book`, `/v1/markets/${AHEAD_SLUG}/book`]);
  assert.deepEqual(sink.got.slice(3), [
    ["q", "polymarket_us", AHEAD_KEY, "away", T0 + 60_250, 24, 100, 26, 200],
    ["q", "polymarket_us", AHEAD_KEY, "home", T0 + 60_250, 74, 200, 76, 100],
    ["k", "polymarket_us", AHEAD_KEY, "p"],
  ]);
  // inside five seconds of that read no other game ahead is asked for, whatever is waiting
  await pass(4_000, [SLUG]);
  // then the other game ahead, which has waited longest
  await pass(1_000, [SLUG, LATER_SLUG]);
  // and each again only once its minute has passed
  await pass(30_000, [SLUG]);
  await pass(25_000, [SLUG, AHEAD_SLUG]);
  await pass(5_000, [SLUG, LATER_SLUG]);
  const ahead = (): Record<string, unknown> => src.health().ahead as Record<string, unknown>;
  assert.deepEqual([src.health().games, src.health().gamesAhead, ahead()], [1, 3, { oneReadEverySec: 5, booksPolled: 4, failed: 0 }]);

  // the venue refuses a read ahead: these reads wait twice as long, and the game being played is read as before
  refuse = AHEAD_SLUG;
  await pass(60_000, [SLUG, AHEAD_SLUG]);
  assert.deepEqual([ahead().oneReadEverySec, ahead().slowedFromSec, ahead().failed, src.health().everySec, src.health().slowedFromSec, src.health().failed], [10, 5, 1, 30, undefined, 0]);
  assert.match(String(ahead().lastError), /^nba:BOS:NYK:2026-11-10: /);
  await pass(5_000, [SLUG]);
  refuse = "";
  await pass(5_000, [SLUG, LATER_SLUG]);
  assert.deepEqual([ahead().oneReadEverySec, ahead().slowedFromSec], [5, undefined]);
  // a pass the venue refuses of the game being played is not followed by a read ahead
  refuse = SLUG;
  await pass(60_000, [SLUG]);
  refuse = "";
  // nothing was looked up: not a market of a game ahead, and not the one the host has not found
  assert.equal(asked.some((a) => !a.endsWith("/book")), false);
  assert.equal(asked.some((a) => a.includes("mia-orl")), false);
});

test("a game ahead with the stream: its market is one more of the same connection, asked for after the games being played; its book is the stream's and the public copy only checks it, every five minutes; and a stream found behind by that check is not dropped while it holds a game being played", async () => {
  const venue = await standIn();
  const asked: string[] = [];
  const copies: Record<string, object> = {};
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    asked.push(url.pathname);
    const slug = url.pathname.split("/")[3];
    if (url.pathname.endsWith("/book")) return json({ marketData: copies[slug] ?? { bids: [level("0.24", "100")], offers: [level("0.26", "200")], transactTime: iso(T0) } });
    return json({}, 404);
  }) as typeof fetch;
  let now = T0 + 60 * S;
  const src = new PolyUsPlay({ fetchImpl, now: () => now, signer: SIGNER, log: () => {}, marketOf: (key) => KNOWN[key] ?? null, stream: { url: venue.url, backoffMs: [60_000] } });
  const sink = catcher();
  const book = (slug: string, bid: string, ask: string, ms: number): void => venue.say({ marketData: { marketSlug: slug, bids: [level(bid, "300")], offers: [level(ask, "150")], state: "MARKET_STATE_OPEN", transactTime: iso(ms) } });
  const reads = (slug: string): number => asked.filter((a) => a === `/v1/markets/${slug}/book`).length;
  try {
    src.watch([GAME], [AHEAD_GAME]);
    src.start(sink);
    await until("the subscription", () => venue.asked.length === 1);
    // one connection and one subscription: the game being played, then the game ahead
    assert.deepEqual([venue.handshakes.length, venue.asked], [1, [{ subscribe: { requestId: "play-1-1", subscriptionType: "SUBSCRIPTION_TYPE_MARKET_DATA", marketSlugs: [SLUG, AHEAD_SLUG] } }]]);
    await until("the first pass and its read ahead", () => src.health().passes === 1 && reads(AHEAD_SLUG) === 1);
    sink.got.length = 0;
    book(SLUG, "0.40", "0.42", T0 + 61_000);
    book(AHEAD_SLUG, "0.30", "0.32", T0 + 61_500);
    await until("both books", () => sink.got.filter((g) => g[0] === "q").length === 4);
    assert.deepEqual(sink.got.filter((g) => g[0] === "q" && g[2] === AHEAD_KEY), [
      ["q", "polymarket_us", AHEAD_KEY, "away", T0 + 61_500, 30, 300, 32, 150],
      ["q", "polymarket_us", AHEAD_KEY, "home", T0 + 61_500, 68, 150, 70, 300],
    ]);
    // a line a second that the stream was being heard, of the game ahead too
    await until("a line that it was being heard", () => sink.got.some((g) => g[0] === "k" && g[2] === AHEAD_KEY && g[3] === "s"), 3000);
    // held by the stream, the game ahead is asked of the public address only to check the stream by: not once in
    // four and a half minutes of passes, and once when five minutes have gone since it was last asked
    const before = reads(AHEAD_SLUG);
    // the copy that check will read is the later of the two by the venue's own stamps, and at other prices
    copies[AHEAD_SLUG] = { bids: [level("0.35", "100")], offers: [level("0.37", "200")], transactTime: iso(T0 + 300 * S) };
    const beats = (): number => (src.health().stream as { heartbeats: number }).heartbeats;
    for (let i = 1; i <= 10; i += 1) {
      now += 30 * S;
      if (i === 10) sink.got.length = 0;
      const had = beats();
      venue.say({ heartbeat: {} });
      await until("the heartbeat", () => beats() === had + 1);
      await src.once();
      await new Promise((r) => setTimeout(r, 10));
      if (i < 10) assert.equal(reads(AHEAD_SLUG), before);
    }
    await until("the check", () => reads(AHEAD_SLUG) === before + 1 && sink.got.some((g) => g[0] === "q" && g[2] === AHEAD_KEY));
    // the stream is behind on this game. It also holds a game being played, so it is not dropped (that would be a hole
    // in that game): the later copy is written, and the stream is left to the checks of the game being played
    assert.deepEqual(sink.got.filter((g) => g[2] === AHEAD_KEY && g[3] !== "s"), [
      ["q", "polymarket_us", AHEAD_KEY, "away", T0 + 300 * S, 35, 100, 37, 200],
      ["q", "polymarket_us", AHEAD_KEY, "home", T0 + 300 * S, 63, 200, 65, 100],
      ["k", "polymarket_us", AHEAD_KEY, "p"],
    ]);
    const stream = src.health().stream as { state: string; holes: number; connects: number };
    assert.deepEqual([stream.state, stream.holes, stream.connects, sink.got.filter((g) => g[0] === "h")], ["live", 0, 1, []]);
    const ahead = src.health().ahead as Record<string, unknown>;
    assert.deepEqual([ahead.streamChecks, ahead.foundBehind, ahead.booksPolled, (src.health().streamChecks as { foundBehind: number }).foundBehind], [1, 1, 2, 0]);
    // the game's own reading begins: only its book is written again, and nothing is asked of the stream for it
    src.watch([GAME, AHEAD_GAME], []);
    sink.got.length = 0;
    src.resend(new Set([AHEAD_KEY]));
    assert.deepEqual(sink.got.map((g) => [g[0], g[2], g[3]]), [["q", AHEAD_KEY, "away"], ["q", AHEAD_KEY, "home"]]);
    assert.equal(venue.asked.length, 1);
    // with no game being played held by the stream, the same finding drops it: nothing is lost by a hole but the time ahead
    src.watch([], [AHEAD_GAME]);
    sink.got.length = 0;
    copies[AHEAD_SLUG] = { bids: [level("0.45", "100")], offers: [level("0.47", "200")], transactTime: iso(now) };
    for (let i = 1; i <= 10; i += 1) {
      now += 30 * S;
      const had = beats();
      venue.say({ heartbeat: {} });
      await until("the heartbeat", () => beats() === had + 1);
      await src.once();
    }
    await until("the hole", () => sink.got.some((g) => g[0] === "h"));
    assert.deepEqual(sink.got.filter((g) => g[0] === "h").map((g) => [g[2], String(g[3]).replace(/\d+s behind/, "N s behind")]), [[AHEAD_KEY, `its book of ${AHEAD_SLUG} was N s behind the venue's public copy`]]);
  } finally {
    src.stop();
    await venue.close();
  }
});

// ---- trades ----------------------------------------------------------------------------------

/** a second game, whose market is priced in the HOME club: New York is its long side */
const KEY2 = "nba:BOS:NYK:2026-11-09";
const SLUG2 = "aec-nba-nyk-bos-2026-11-09";
const GAME2: Game = { ...GAME, key: KEY2, awayCode: "BOS", homeCode: "NYK", awayName: "Boston Celtics", homeName: "New York Knicks", listings: [listing("polymarket_us", SLUG2, 0.095)] };
const MARKET2 = { ...MARKET, slug: SLUG2, marketSides: [{ long: true, team: { abbreviation: "nyk" }, description: "Knicks" }, { long: false, team: { abbreviation: "bos" }, description: "Celtics" }] };
const amount = (value: string): { value: string; currency: string } => ({ value, currency: "USD" });
/** a trade as the venue's documents show one: the price and the size as amounts, each party's side and intent */
const tradeFrame = (slug: string, price: string, qty: string, atMs: number, taker: object | null, maker: object = { side: "ORDER_SIDE_BUY", intent: "ORDER_INTENT_BUY_LONG" }): object => ({
  requestId: "play-trades-1-1",
  subscriptionType: "SUBSCRIPTION_TYPE_TRADE",
  trade: { marketSlug: slug, price: amount(price), quantity: amount(qty), tradeTime: iso(atMs), maker, ...(taker ? { taker } : {}) },
});

test("Polymarket US's trades: asked of the same connection after the books, each written on the side of the club the market is priced in, at that club's price, bought when the order that took the price bought that club; and a trade that does not say which way it went, when, for how much or how many is counted and never written", async () => {
  const venue = await standIn();
  const pub = publicBook();
  const now = T0 + 60 * S;
  const src = new PolyUsPlay({ fetchImpl: pub.fetchImpl, now: () => now, signer: SIGNER, log: () => {}, marketOf: (key) => (key === KEY ? MARKET : key === KEY2 ? MARKET2 : null) as never, stream: { url: venue.url, backoffMs: [60_000] } });
  const sink = catcher();
  const trades = (): unknown[][] => sink.got.filter((g) => g[0] === "t");
  const told = (): Record<string, unknown> => (src.health().stream as { trades: Record<string, unknown> }).trades;
  try {
    src.watch([GAME, GAME2]);
    src.start(sink);
    await until("both subscriptions", () => venue.asked.length === 1 && venue.askedTrades.length === 1);
    // one connection; the books asked for first, the trades after them and under an id of their own
    assert.equal(venue.handshakes.length, 1);
    assert.deepEqual(venue.order, ["play-1-1", "play-trades-1-1"]);
    assert.deepEqual(venue.askedTrades, [{ subscribe: { requestId: "play-trades-1-1", subscriptionType: "SUBSCRIPTION_TYPE_TRADE", marketSlugs: [SLUG, SLUG2] } }]);

    // ---- Cleveland is the long side of its market, and the away club: its trades are on the away side
    // an order that sold Cleveland took 55.5 for half a contract
    venue.say(tradeFrame(SLUG, "0.555", "0.50", now + 1 * S, { side: "ORDER_SIDE_SELL", intent: "ORDER_INTENT_SELL_LONG" }));
    // one that bought Cleveland took 56 for twelve
    venue.say(tradeFrame(SLUG, "0.56", "12", now + 2 * S, { side: "ORDER_SIDE_BUY", intent: "ORDER_INTENT_BUY_LONG" }));
    // one that bought CHARLOTTE at 58: the venue gives Cleveland's price, 42, and that order sold Cleveland, whatever its `side` says
    venue.say(tradeFrame(SLUG, "0.42", "3", now + 3 * S, { side: "ORDER_SIDE_BUY", intent: "ORDER_INTENT_BUY_SHORT" }));
    // one that sold Charlotte: it bought Cleveland
    venue.say(tradeFrame(SLUG, "0.43", "4", now + 4 * S, { side: "ORDER_SIDE_SELL", intent: "ORDER_INTENT_SELL_SHORT" }));
    // the other spelling, the size bare, and no intent: the side is all there is to read
    venue.say({ trade: { market_slug: SLUG, price: { value: "0.44" }, quantity: "7", trade_time: iso(now + 5 * S), taker: { side: "ORDER_SIDE_BUY" } } });
    // ---- New York is the long side of its market, and the HOME club: its trades are on the home side
    venue.say(tradeFrame(SLUG2, "0.61", "5", now + 6 * S, { side: "ORDER_SIDE_BUY", intent: "ORDER_INTENT_BUY_LONG" }));
    venue.say(tradeFrame(SLUG2, "0.60", "9", now + 7 * S, { side: "ORDER_SIDE_BUY", intent: "ORDER_INTENT_BUY_SHORT" }));

    // ---- never written: a direction is not made up, nor a time, a price or a size
    venue.say(tradeFrame(SLUG, "0.50", "1", now + 8 * S, null));
    venue.say(tradeFrame(SLUG, "0.50", "1", now + 8 * S, { side: "ORDER_SIDE_BUY", intent: "ORDER_INTENT_OF_A_KIND_NOT_KNOWN" }));
    venue.say(tradeFrame(SLUG, "0.50", "1", now + 8 * S, { side: "ORDER_SIDE_OF_A_KIND_NOT_KNOWN" }));
    venue.say({ trade: { marketSlug: SLUG, price: amount("0.50"), quantity: amount("1"), taker: { intent: "ORDER_INTENT_BUY_LONG" } } });
    venue.say(tradeFrame(SLUG, "0", "1", now + 8 * S, { intent: "ORDER_INTENT_BUY_LONG" }));
    venue.say(tradeFrame(SLUG, "1.00", "1", now + 8 * S, { intent: "ORDER_INTENT_BUY_LONG" }));
    venue.say(tradeFrame(SLUG, "0.50", "", now + 8 * S, { intent: "ORDER_INTENT_BUY_LONG" }));
    // a size under a hundredth of a contract: none the record can hold
    venue.say(tradeFrame(SLUG, "0.50", "0.004", now + 8 * S, { intent: "ORDER_INTENT_BUY_LONG" }));
    // made a minute before this connection opened: heard on the one before, or by nobody
    venue.say(tradeFrame(SLUG, "0.50", "1", now - 60 * S, { intent: "ORDER_INTENT_BUY_LONG" }));
    // a market that was not asked for
    venue.say(tradeFrame("aec-nba-mia-orl-2026-11-09", "0.50", "1", now + 8 * S, { intent: "ORDER_INTENT_BUY_LONG" }));
    // the venue answers the subscription to trades with an error: the trades' own, the books are as they were
    venue.say({ requestId: "play-trades-1-1", error: "trades are not given to this key" });
    // the last, so that everything before it has been heard
    venue.say(tradeFrame(SLUG, "0.57", "2.25", now + 9 * S, { side: "ORDER_SIDE_BUY", intent: "ORDER_INTENT_BUY_LONG" }));
    await until("the last trade", () => trades().length === 8);

    assert.deepEqual(trades(), [
      ["t", "polymarket_us", KEY, "away", now + 1 * S, 55.5, 0.5, false],
      ["t", "polymarket_us", KEY, "away", now + 2 * S, 56, 12, true],
      ["t", "polymarket_us", KEY, "away", now + 3 * S, 42, 3, false],
      ["t", "polymarket_us", KEY, "away", now + 4 * S, 43, 4, true],
      ["t", "polymarket_us", KEY, "away", now + 5 * S, 44, 7, true],
      ["t", "polymarket_us", KEY2, "home", now + 6 * S, 61, 5, true],
      ["t", "polymarket_us", KEY2, "home", now + 7 * S, 60, 9, false],
      ["t", "polymarket_us", KEY, "away", now + 9 * S, 57, 2.25, true],
    ]);
    assert.deepEqual(told(), {
      state: "asked for",
      marketsAskedFor: 2,
      heard: 18,
      handedOn: 8,
      fromBeforeTheConnection: 1,
      withoutADirection: 3,
      withoutATime: 1,
      withoutAPriceOrSize: 4,
      notAskedFor: 1,
      errors: 1,
      lastTradeAt: iso(now + 9 * S),
      lastError: "the venue answered the subscription to trades with an error: trades are not given to this key",
    });
    const stream = src.health().stream as Record<string, unknown>;
    assert.deepEqual([src.health().streamTrades, stream.state, stream.errors, stream.lastError, stream.holes, stream.otherFrames, src.streaming], [8, "live", 0, undefined, 0, 0, true]);
  } finally {
    src.stop();
    await venue.close();
  }
});

test("Polymarket US's trades on file: a line of venue p in the record's own units, in the game's time ahead as in the game, and nothing of a trade reaches the live engine; switched off, the stream is asked for the books alone", async () => {
  const venue = await standIn();
  const pub = publicBook();
  const dir = tmp("trades");
  let now = T0 - 3 * 3_600_000;
  const poly = new PolyUsPlay({ fetchImpl: pub.fetchImpl, now: () => now, signer: SIGNER, log: () => {}, marketOf: () => MARKET as never, stream: { url: venue.url, backoffMs: [60_000] } });
  const rec = new PlayRecorder({ dir, now: () => now, log: () => {}, sources: [poly], live: true, aheadMs: { nba: 6 * 3_600_000 } });
  const events: LiveEvent[] = [];
  rec.live!.listen((e) => void events.push(e));
  const heard = (): number => ((poly.health().stream as { trades: { handedOn: number } }).trades.handedOn);
  try {
    // three hours before the start: the game is in its time ahead
    rec.watch([GAME], now);
    rec.start();
    await until("both subscriptions", () => venue.asked.length === 1 && venue.askedTrades.length === 1);
    assert.deepEqual([rec.games().length, rec.gamesAhead().length], [0, 1]);
    venue.say(tradeFrame(SLUG, "0.555", "0.50", now + 1 * S, { side: "ORDER_SIDE_SELL", intent: "ORDER_INTENT_SELL_LONG" }));
    await until("the trade ahead", () => heard() === 1);
    // five minutes before the start: the game's own reading
    now = T0 - 5 * 60_000;
    rec.watch([GAME], now);
    assert.deepEqual([rec.games().length, rec.gamesAhead().length], [1, 0]);
    venue.say(tradeFrame(SLUG, "0.4275", "125.5", now + 2 * S, { side: "ORDER_SIDE_BUY", intent: "ORDER_INTENT_BUY_LONG" }));
    await until("the trade in the game", () => heard() === 2);
    rec.stop();
    const text = readFileSync(join(dir, "nba_CLE_CHA_2026-11-09.play.jsonl"), "utf8");
    const lines = text.split("\n").filter((l) => l.startsWith('["t"'));
    // hundredths of a cent and hundredths of a contract, whole numbers; the one of the time ahead marked as its lines are
    assert.deepEqual(lines, [`["t","p","a",${T0 - 3 * 3_600_000 + 1 * S},5550,50,0,1]`, `["t","p","a",${T0 - 5 * 60_000 + 2 * S},4275,12550,1]`]);
    const game = parsePlay(text);
    assert.deepEqual(game.trades, [{ venue: "polymarket_us", side: "away", ms: T0 - 5 * 60_000 + 2 * S, price: 4275, qty: 12550, buy: true }]);
    assert.deepEqual(game.ahead.trades, [{ venue: "polymarket_us", side: "away", ms: T0 - 3 * 3_600_000 + 1 * S, price: 5550, qty: 50, buy: false }]);
    assert.deepEqual(events.filter((e) => e.type === "signal" || e.type === "gap"), []);
  } finally {
    rec.stop();
    await venue.close();
  }

  // ---- switched off: no subscription to trades, and a trade the venue sent all the same is not read as one
  assert.deepEqual([(playFromEnv({ SPORTS_PLAY_POLY_TRADES: "off" })?.polyUs as { trades?: boolean }).trades, "trades" in (playFromEnv({})?.polyUs ?? {})], [false, false]);
  const quiet = await standIn();
  const src = new PolyUsPlay({ fetchImpl: pub.fetchImpl, now: () => T0, signer: SIGNER, log: () => {}, marketOf: () => MARKET as never, trades: false, stream: { url: quiet.url, backoffMs: [60_000] } });
  const sink = catcher();
  try {
    src.watch([GAME]);
    src.start(sink);
    await until("the subscription", () => quiet.asked.length === 1);
    quiet.say(tradeFrame(SLUG, "0.555", "0.50", T0 + 1 * S, { side: "ORDER_SIDE_SELL", intent: "ORDER_INTENT_SELL_LONG" }));
    quiet.say({ marketData: { marketSlug: SLUG, bids: [level("0.40", "300")], offers: [level("0.42", "150")], state: "MARKET_STATE_OPEN", transactTime: iso(T0) } });
    await until("the stream's book", () => (src.health().stream as { books: number }).books === 1);
    const stream = src.health().stream as Record<string, unknown>;
    assert.deepEqual([quiet.askedTrades, quiet.order, sink.got.filter((g) => g[0] === "t"), stream.trades, stream.otherFrames], [[], ["play-1-1"], [], "off: not asked for (SPORTS_PLAY_POLY_TRADES)", 1]);
  } finally {
    src.stop();
    await quiet.close();
  }
});

test("the books come first: a stream the venue closes twice running just after trades were asked for, with none heard, is opened again without them, and they are asked for again when the rest is over", async () => {
  const venue = await standIn();
  let now = T0;
  const lines: string[] = [];
  const got: unknown[] = [];
  const stream = new PolyUsPlayStream({ signer: SIGNER, now: () => now, log: (l) => void lines.push(l), url: venue.url, backoffMs: [20], onBook: () => {}, onHole: () => {}, onTrade: (slug, t) => void got.push([slug, t.priceCents, t.qty, t.takerBoughtLong]) });
  const state = (): string => String((stream.status().trades as { state: string }).state);
  const opened = async (n: number): Promise<void> => until(`connection ${n}`, () => venue.sockets.length === n && venue.asked.length === n && stream.status().state === "live");
  try {
    stream.watch([SLUG]);
    await opened(1);
    await until("trades asked for", () => venue.askedTrades.length === 1);
    // a trade was heard on this connection: its closing says nothing against the trades
    venue.say(tradeFrame(SLUG, "0.50", "1", now + 1, { intent: "ORDER_INTENT_BUY_LONG" }));
    await until("the trade", () => got.length === 1);
    assert.deepEqual(got, [[SLUG, 50, 1, true]]);
    venue.sockets[0].close();
    await opened(2);
    await until("trades asked for again", () => venue.askedTrades.length === 2);
    // closed at once, trades asked for and none heard: once is not held against them
    venue.sockets[1].close();
    await opened(3);
    await until("trades asked for a third time", () => venue.askedTrades.length === 3);
    assert.equal(state(), "asked for");
    // and a second time running: they rest, and the stream is opened for the books alone
    venue.sockets[2].close();
    await opened(4);
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual([venue.askedTrades.length, venue.order.slice(-2)], [3, ["play-trades-3-3", "play-4-4"]]);
    assert.equal(state(), `resting until ${iso(T0 + 6 * 3_600_000)}: the venue closed the stream twice running just after trades were asked for, and none was heard`);
    assert.equal(lines.filter((l) => l.includes("trades are not asked for again for 6h")).length, 1);
    // the board's next look, with the rest not over: still not asked for. Six hours on: asked for on the connection that is open
    stream.watch([SLUG]);
    now += 6 * 3_600_000 + 1;
    stream.watch([SLUG]);
    await until("trades asked for after the rest", () => venue.askedTrades.length === 4);
    assert.deepEqual([venue.handshakes.length, venue.order.slice(-1), state()], [4, ["play-trades-4-4"], "asked for"]);
  } finally {
    stream.stop();
    await venue.close();
  }
});
