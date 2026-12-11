/**
 * The reference feed in the play record (OpticOdds): the key in a header and never in an
 * address, the game matched by its clubs and start, a sportsbook's price written for each club
 * as it changes, a price taken off the board, the check beside the stream, a stream that drops
 * or is refused, and that none of it reaches the live engine or changes what the replay finds.
 *
 * No test here reaches OpticOdds, and none holds a key of it: the feed is a server on this
 * machine that speaks the wire its documents give. That the feed speaks it so is not shown by
 * any of this.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LEAGUE_TEMPLATES } from "../src/eventCollar/crossVenue/resolutionWhitelist";
import { playFromEnv } from "../src/sportsVenues/collector";
import { OPTIC_BOOKS, OpticOddsPlay, SseParser, opticFixtureFor, opticFixturesOf, opticFromEnv, opticOddOf, opticPriceOf, type RefSink } from "../src/sportsVenues/opticOdds";
import type { LiveEvent } from "../src/sportsVenues/playLive";
import { parsePlay } from "../src/sportsVenues/playRecord";
import { PlayRecorder } from "../src/sportsVenues/playRecorder";
import { analysePlay } from "../src/sportsVenues/playReplay";
import type { PlaySink, PlaySource } from "../src/sportsVenues/playSources";
import type { Game, SideQuote, Venue, VenueListing } from "../src/sportsVenues/types";

const T0 = Date.parse("2026-11-10T00:30:00Z");
const KEY = "nba:CLE:CHA:2026-11-09";
const S = 1000;
const SECRET = "oo-test-0123456789abcdef-not-a-real-key";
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
  listings: [listing("kalshi", "KXNBAGAME-26NOV09CLECHA-CLE|KXNBAGAME-26NOV09CLECHA-CHA", 0.07), listing("polymarket_us", "aec-nba-cle-cha-2026-11-09", 0.095), listing("novig", "nv-1", 0.06)],
};
const NBA = LEAGUE_TEMPLATES.find((t) => t.league === "nba")!;
const CLE = "8B1A5C0A1D11";
const CHA = "3E77C0DE2B22";
/** the game as /fixtures/active lists it, in the shape of the documents' example */
const fixture = (id: string, startMs: number, away = "Cleveland Cavaliers", home = "Charlotte Hornets"): Record<string, unknown> => ({
  id,
  game_id: "12345-67890-2026-11-09",
  start_date: new Date(startMs).toISOString().replace(".000Z", "Z"),
  home_competitors: [{ id: home === "Charlotte Hornets" ? CHA : "AAAA00000001", name: home, abbreviation: "CHA" }],
  away_competitors: [{ id: away === "Cleveland Cavaliers" ? CLE : "AAAA00000002", name: away, abbreviation: "CLE" }],
  home_team_display: home,
  away_team_display: away,
  status: "unplayed",
  is_live: false,
  sport: { id: "basketball", name: "Basketball" },
  league: { id: "nba", name: "NBA" },
});
const FIX = "A69FA4D64518";
/** a price as the stream sends it, in the shape of the documents' example */
const odd = (book: string, club: "CLE" | "CHA", price: number, stampMs: number, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  fixture_id: FIX,
  game_id: "12345-67890-2026-11-09",
  grouping_key: "default",
  id: `12345-67890-2026-11-09:${book.toLowerCase()}:moneyline:${club}`,
  is_live: false,
  is_main: true,
  league: "NBA",
  limits: null,
  market: "Moneyline",
  name: club === "CLE" ? "Cleveland Cavaliers" : "Charlotte Hornets",
  player_id: "",
  points: null,
  price,
  selection: club === "CLE" ? "Cleveland Cavaliers" : "Charlotte Hornets",
  selection_line: "",
  sport: "basketball",
  sportsbook: book,
  team_id: club === "CLE" ? CLE : CHA,
  timestamp: stampMs / 1000,
  ...more,
});

const tmp = (name: string): string => mkdtempSync(join(tmpdir(), `sv-optic-${name}-`));
const until = async (what: string, ok: () => boolean, ms = 5000): Promise<void> => {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

interface Asked {
  path: string;
  q: URLSearchParams;
  key: string | undefined;
  url: string;
}

/** The feed, stood in for: what each request carried, the games and prices it answers with, and the open streams to speak through. */
async function standIn(): Promise<{
  url: string;
  asked: Asked[];
  fixtures: Array<Record<string, unknown>>;
  /** the prices as they stand, as /fixtures/odds lists them under their game */
  standing: Array<Record<string, unknown>>;
  refuse: boolean;
  streams: ServerResponse[];
  say: (event: string, data: unknown, id?: string) => void;
  raw: (text: string) => void;
  /** the feed ends the stream as a server does; `drop` cuts it as a broken road does */
  end: () => void;
  drop: () => void;
  close: () => Promise<void>;
}> {
  const self = {
    url: "",
    asked: [] as Asked[],
    fixtures: [fixture(FIX, T0)] as Array<Record<string, unknown>>,
    standing: [] as Array<Record<string, unknown>>,
    refuse: false,
    streams: [] as ServerResponse[],
    say: (_e: string, _d: unknown, _id?: string): void => {},
    raw: (_t: string): void => {},
    end: (): void => {},
    drop: (): void => {},
    close: async (): Promise<void> => {},
  };
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://feed");
    self.asked.push({ path: u.pathname, q: u.searchParams, key: req.headers["x-api-key"] as string | undefined, url: req.url ?? "" });
    const json = (status: number, body: unknown): void => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (self.refuse || req.headers["x-api-key"] !== SECRET) return json(401, { message: `Invalid API key ${req.headers["x-api-key"]}` });
    if (u.pathname === "/fixtures/active") return json(200, { data: self.fixtures, page: 1, has_more: false });
    if (u.pathname === "/fixtures/odds") {
      const ids = u.searchParams.getAll("fixture_id");
      return json(200, { data: self.fixtures.filter((f) => ids.includes(String(f.id))).map((f) => ({ ...f, odds: self.standing.map(({ fixture_id: _f, ...rest }) => rest) })) });
    }
    if (u.pathname.startsWith("/stream/odds/")) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write("event: connected\nretry: 5000\ndata: ok go\n\n");
      self.streams.push(res);
      return;
    }
    json(404, { message: "not found" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  self.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  self.raw = (text) => void self.streams[self.streams.length - 1].write(text);
  self.say = (event, data, id) => self.raw(`event: ${event}\n${id ? `id: ${id}\n` : ""}retry: 5000\ndata: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);
  self.end = () => void self.streams[self.streams.length - 1].end();
  self.drop = () => self.streams[self.streams.length - 1].destroy();
  self.close = async () => {
    for (const s of self.streams) s.destroy();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  };
  return self;
}

/** Everything the feed hands on, in the order it came. */
function catcher(): RefSink & { got: unknown[][] } {
  const got: unknown[][] = [];
  return {
    got,
    game: (key, f) => void got.push(["game", key, f.id, f.away, f.home, f.startMs]),
    price: (key, book, side, p) => void got.push(["price", key, book, side, p.bookMs, p.price, ...(p.read ? ["read"] : [])]),
    heard: (key) => {
      if (got[got.length - 1]?.[0] !== "heard") got.push(["heard", key]);
    },
    hole: (key, _ms, why) => void got.push(["hole", key, why]),
  };
}
const prices = (c: { got: unknown[][] }): unknown[][] => c.got.filter((g) => g[0] === "price").map((g) => g.slice(2));

test("the settings and the wire's small parts: the key by any of its names and the off switch, at most five books, American odds as what $1 paid costs, events that arrive in pieces, and only a game's winner at its main line", () => {
  // no key: off, and no problem to say
  assert.deepEqual(opticFromEnv({}), { key: null, books: [...OPTIC_BOOKS], problem: null });
  assert.equal(opticFromEnv({ OPTIC_ODDS_KEY: ` ${SECRET} ` }).key, SECRET);
  assert.equal(opticFromEnv({ OPTICODDS_API_KEY: SECRET }).key, SECRET);
  assert.equal(opticFromEnv({ OPTIC_ODDS_API_KEY: SECRET }).key, SECRET);
  const off = opticFromEnv({ OPTIC_ODDS_KEY: SECRET, SPORTS_PLAY_OPTIC: "off" });
  assert.deepEqual([off.key, off.problem], [null, "switched off (SPORTS_PLAY_OPTIC)"]);
  // the books named, once each, and no more than the feed takes in one connection
  assert.deepEqual(opticFromEnv({ OPTIC_ODDS_KEY: SECRET, SPORTS_PLAY_OPTIC_BOOKS: "Pinnacle, Circa Sports ,pinnacle,, DraftKings" }).books, ["Pinnacle", "Circa Sports", "DraftKings"]);
  const many = opticFromEnv({ OPTIC_ODDS_KEY: SECRET, SPORTS_PLAY_OPTIC_BOOKS: "a,b,c,d,e,f,g" });
  assert.deepEqual([many.books, /only the first 5 books/.test(many.problem ?? "")], [["a", "b", "c", "d", "e"], true]);
  // the recorder's settings carry it, and say nothing of the key in the problem
  assert.equal(playFromEnv({ OPTIC_ODDS_KEY: SECRET })?.optic?.key, SECRET);
  assert.equal(playFromEnv({})?.optic?.key, null);

  // +150 pays $1 for 40 cents; -150 for 60; even money for 50; nothing between -100 and 100 is American odds
  assert.deepEqual([150, -150, 100, -100, "+198", -230, 0, 50, -99, "x", null, 1e9].map(opticPriceOf), [4000, 6000, 5000, 5000, 3356, 6970, 0, 0, 0, 0, 0, 0]);

  // an event is whole at its blank line, however the bytes were cut; comments and unknown fields are passed over
  const p = new SseParser();
  assert.deepEqual(p.push("event: connected\nretry: 5000\ndata: ok go\n\nevent: od"), [{ event: "connected", id: "", data: "ok go" }]);
  assert.deepEqual(p.push("ds\r\nid: 1730079534820-2\r"), []);
  assert.deepEqual(p.push('\ndata: {"a":1}\r\n: a comment\r\n\r\n'), [{ event: "odds", id: "1730079534820-2", data: '{"a":1}' }]);
  assert.deepEqual(p.push("data: one\ndata: two\n\n\n"), [{ event: "message", id: "", data: "one\ntwo" }]);

  // a price of the game's winner at its main line, and nothing else
  assert.deepEqual(opticOddOf(odd("Circa Sports", "CLE", -130, T0)), { fixture: FIX, book: "circa_sports", teamId: CLE, name: "Cleveland Cavaliers", price: 5652, bookMs: T0 });
  assert.equal(opticOddOf(odd("BetMGM", "CLE", -130, T0, { market: "1st Half Moneyline" })), null);
  assert.equal(opticOddOf(odd("BetMGM", "CLE", -130, T0, { is_main: false })), null);
  assert.equal(opticOddOf(odd("BetMGM", "CLE", -130, T0, { fixture_id: "" })), null);
  // a read lists a price under its game and names the market by its id
  assert.equal(opticOddOf({ sportsbook: "BetMGM", market: "Moneyline", market_id: "moneyline", name: "Cleveland Cavaliers", price: 132, timestamp: 1724865905.59815 }, FIX)?.bookMs, 1724865905598);

  // the feed's game for ours: both clubs the same way round and the starts within twelve hours; never one of two
  const rows = opticFixturesOf({ data: [fixture("LATER", T0 + 26 * 3_600_000), fixture(FIX, T0 + 5 * 60_000), fixture("BACK", T0 + 3_600_000, "Charlotte Hornets", "Cleveland Cavaliers"), { id: "", start_date: "x" }] });
  assert.deepEqual(rows.map((r) => r.id), ["LATER", FIX, "BACK"]);
  assert.equal(opticFixtureFor(GAME, rows, NBA)?.id, FIX);
  assert.equal(opticFixtureFor(GAME, [...rows, ...opticFixturesOf({ data: [fixture("TWIN", T0 + 2 * 3_600_000)] })], NBA), null);
});

test("with a key: the key in a header and in no address, the game found by its clubs, one stream asked for the books' moneylines, each price written for its club as it changes, and what is not asked for counted and left", async () => {
  const feed = await standIn();
  const to = catcher();
  let now = T0 - 5 * 60_000;
  const logs: string[] = [];
  const src = new OpticOddsPlay({ key: SECRET, books: ["Pinnacle", "Circa Sports"], to, base: feed.url, now: () => now, log: (l) => void logs.push(l), tickMs: 10, checkMs: 1e9, silenceMs: 1e9 });
  try {
    src.watch([GAME, { ...GAME, key: "epl:ARS:CHE:2026-11-09", league: "epl" }]);
    src.start();
    await until("the stream", () => feed.streams.length === 1);
    await until("the prices as they stand to be read", () => feed.asked.some((a) => a.path === "/fixtures/odds"));
    // every request carried the key in its header; no address carried it
    assert.ok(feed.asked.every((a) => a.key === SECRET && !a.url.includes(SECRET) && !a.q.has("key")));
    const games = feed.asked.find((a) => a.path === "/fixtures/active")!;
    assert.equal(games.q.get("league"), "NBA");
    // only the games that start within half a day of ours are asked for, not the league's whole list
    assert.deepEqual([games.q.get("start_date_after"), games.q.get("start_date_before")], [new Date(T0 - 12 * 3_600_000).toISOString().replace(".000Z", "Z"), new Date(T0 + 12 * 3_600_000).toISOString().replace(".000Z", "Z")]);
    const stream = feed.asked.find((a) => a.path.startsWith("/stream/"))!;
    assert.equal(stream.path, "/stream/odds/basketball");
    assert.deepEqual([stream.q.getAll("league"), stream.q.getAll("sportsbook"), stream.q.get("market"), stream.q.get("is_main"), stream.q.get("odds_format")], [["NBA"], ["Pinnacle", "Circa Sports"], "Moneyline", "true", "AMERICAN"]);
    const read = feed.asked.find((a) => a.path === "/fixtures/odds")!;
    assert.deepEqual([read.q.getAll("fixture_id"), read.q.getAll("sportsbook"), read.q.get("market"), read.q.get("is_main")], [[FIX], ["Pinnacle", "Circa Sports"], "Moneyline", "true"]);
    // the game as the feed lists it is said once
    assert.deepEqual(to.got[0], ["game", KEY, FIX, "Cleveland Cavaliers", "Charlotte Hornets", T0]);

    // Pinnacle: Cleveland -130, Charlotte +115; then one event of two books
    const stamp = now - 300;
    feed.say("odds", { data: [odd("Pinnacle", "CLE", -130, stamp), odd("Pinnacle", "CHA", 115, stamp)], entry_id: "1-0", type: "odds" }, "1-0");
    await until("the first prices", () => prices(to).length === 2);
    assert.deepEqual(prices(to), [["pinnacle", "away", stamp, 5652], ["pinnacle", "home", stamp, 4651]]);
    // the feed drops a book it does not know without a word: the book asked for that has given no price is named
    assert.deepEqual((src.health() as Record<string, any>).noPriceYetFrom, ["Circa Sports"]);
    // left: another game, a book not asked for, another bet, an alternate line; a ping says only that the stream is up
    feed.say("ping", "2026-11-10T00:25:05Z");
    feed.say("odds", { data: [odd("Pinnacle", "CLE", -140, stamp + 10, { fixture_id: "OTHERGAME" }), odd("BetMGM", "CLE", -140, stamp + 10), odd("Pinnacle", "CLE", -140, stamp + 10, { market: "1st Half Moneyline" }), odd("Circa Sports", "CLE", -125, stamp + 20)] }, "1-1");
    feed.say("fixture-status", { data: { fixture_id: FIX, status: "live" } }, "1-2");
    feed.say("something-new", { data: [] });
    await until("Circa's price", () => prices(to).length === 3);
    assert.deepEqual(prices(to)[2], ["circa_sports", "away", stamp + 20, 5556]);
    const h = src.health() as Record<string, any>;
    assert.equal(h.noPriceYetFrom, undefined);
    assert.deepEqual([h.games, h.found, h.pricesHeld, h.prices, h.notAGameRead, h.notABookAsked, h.otherEvents, h.lastOtherEvent, h.streams.nba.state], [1, 1, 3, 3, 1, 1, 1, "something-new", "live"]);
    assert.ok(to.got.some((g) => g[0] === "heard"));
    assert.ok(!JSON.stringify(h).includes(SECRET) && !logs.join("\n").includes(SECRET));

    // a club the feed names by a name alone is still known; a price the same as the one held is written by the record's own rule, not here
    now += 2 * S;
    feed.say("odds", { data: [odd("Circa Sports", "CHA", 105, now - 200, { team_id: "", name: "Charlotte Hornets" })] }, "1-3");
    await until("Charlotte at Circa", () => prices(to).length === 4);
    assert.deepEqual(prices(to)[3], ["circa_sports", "home", now - 200, 4878]);

    // a game let go: its stream is closed, and nothing more of it is kept
    src.watch([]);
    await until("the stream to be closed", () => (src.health() as Record<string, any>).streams.nba.state === "idle: no game to watch");
    assert.equal((src.health() as Record<string, any>).pricesHeld, 0);
  } finally {
    src.stop();
    await feed.close();
  }
});

test("a price taken off the board is written as none; the check beside the stream writes a later price the stream did not send, leaves an older one, and takes a price as gone only when the stream gave it well before", async () => {
  const feed = await standIn();
  const to = catcher();
  let now = T0 + 60 * S;
  const src = new OpticOddsPlay({ key: SECRET, books: ["Pinnacle"], to, base: feed.url, now: () => now, log: () => {}, tickMs: 10, checkMs: 1e9, silenceMs: 1e9 });
  try {
    // the stream sends changes; what stood when it opened comes from the read that follows its opening
    feed.standing = [odd("Pinnacle", "CLE", -130, now - 5 * S), odd("Pinnacle", "CHA", 115, now - 5 * S)];
    src.watch([GAME]);
    src.start();
    await until("the prices as they stood", () => prices(to).length === 2);
    // and each is marked as read, not heard on the stream: when it arrived is no measure of when the book moved
    assert.deepEqual(prices(to), [["pinnacle", "away", now - 5 * S, 5652, "read"], ["pinnacle", "home", now - 5 * S, 4651, "read"]]);
    assert.equal((src.health() as Record<string, any>).laterAtTheCheck, 0);

    // in play the book takes both off its board, then posts them again
    now += 20 * S;
    feed.say("locked-odds", { data: [odd("Pinnacle", "CLE", -130, now - 5 * S - 20 * S), odd("Pinnacle", "CHA", 115, now - 5 * S - 20 * S)] }, "2-0");
    await until("the lock", () => prices(to).length === 4);
    assert.deepEqual(prices(to).slice(2), [["pinnacle", "away", now - 25 * S, 0], ["pinnacle", "home", now - 25 * S, 0]]);
    feed.say("odds", { data: [odd("Pinnacle", "CLE", -160, now - 100), odd("Pinnacle", "CHA", 140, now - 100)] }, "2-1");
    await until("the prices posted again", () => prices(to).length === 6);
    const posted = now - 100;

    // the check, 15 seconds on: an older price than the stream's is left; a later one is written and counted
    now += 15 * S;
    feed.standing = [odd("Pinnacle", "CLE", -150, posted - 1), odd("Pinnacle", "CHA", 150, posted + 4 * S)];
    await src.check();
    assert.deepEqual(prices(to).slice(6), [["pinnacle", "home", posted + 4 * S, 4000, "read"]]);
    assert.equal((src.health() as Record<string, any>).laterAtTheCheck, 1);
    // the stream then sends that same change: it is the price held, and an older one after it is passed over
    feed.say("odds", { data: [odd("Pinnacle", "CHA", 150, posted + 4 * S), odd("Pinnacle", "CHA", 140, posted)] }, "2-2");
    feed.say("ping", "x");
    await until("the older price to be passed over", () => (src.health() as Record<string, any>).olderThanHeld === 1);

    // a price the read does not list: Cleveland came by the stream 15 seconds before, so it is gone; an answer that lists
    // nothing at all changes nothing
    feed.standing = [];
    await src.check();
    assert.equal(prices(to).length, 8 - 1 + 1);
    feed.standing = [odd("Pinnacle", "CHA", 150, posted + 4 * S)];
    await src.check();
    assert.deepEqual(prices(to).slice(8), [["pinnacle", "away", 0, 0, "read"]]);
    // and one the stream gave a moment ago is not taken as gone: the read may be the older of the two
    feed.say("odds", { data: [odd("Pinnacle", "CLE", -155, now - 50)] }, "2-3");
    await until("Cleveland posted again", () => prices(to).length === 10);
    await src.check();
    assert.equal(prices(to).length, 10);
    assert.equal((src.health() as Record<string, any>).checksFailed, 0);
  } finally {
    src.stop();
    await feed.close();
  }
});

test("a stream that closes or goes silent is a hole and is opened again, with the prices as they stand read again; a key the feed refuses is said in words that carry none of it and tried again", async () => {
  const feed = await standIn();
  const to = catcher();
  let now = T0 + 60 * S;
  const logs: string[] = [];
  const src = new OpticOddsPlay({ key: SECRET, books: ["Pinnacle"], to, base: feed.url, now: () => now, log: (l) => void logs.push(l), tickMs: 10, checkMs: 1e9, silenceMs: 20 * S, backoffMs: [20], refusedMs: 40 });
  try {
    feed.standing = [odd("Pinnacle", "CLE", -130, now - S)];
    src.watch([GAME]);
    src.start();
    await until("the first price", () => prices(to).length === 1);
    // the feed closes the stream
    feed.end();
    await until("the hole", () => to.got.some((g) => g[0] === "hole"));
    assert.deepEqual(to.got.find((g) => g[0] === "hole"), ["hole", KEY, "the reference feed's stream: the feed closed the stream"]);
    // opened again, and the price as it stands is written again though it is the price it was
    await until("the second stream and its read", () => feed.streams.length === 2 && prices(to).length === 2);
    assert.deepEqual(prices(to)[1], ["pinnacle", "away", now - S, 5652, "read"]);

    // 21 seconds with nothing, not even a ping: dropped, and opened again
    now += 21 * S;
    await until("the silence to be found", () => to.got.filter((g) => g[0] === "hole").length === 2);
    assert.match(String(to.got.filter((g) => g[0] === "hole")[1][2]), /nothing heard for 21s/);
    await until("the third stream", () => feed.streams.length === 3 && (src.health() as Record<string, any>).streams.nba.state === "live");
    // a road that breaks under it is a hole as well
    feed.drop();
    await until("the break to be found", () => to.got.filter((g) => g[0] === "hole").length === 3);
    assert.match(String(to.got.filter((g) => g[0] === "hole")[2][2]), /the stream broke/);
    await until("the fourth stream", () => feed.streams.length === 4 && (src.health() as Record<string, any>).streams.nba.state === "live");

    // the key is refused: said, without the key, though the feed's answer repeats it; and tried again
    feed.refuse = true;
    feed.drop();
    await until("the refusal", () => (src.health() as Record<string, any>).streams.nba.state === "refused");
    const h = JSON.stringify(src.health());
    assert.match(h, /the feed refused the key \(401: \{\\"message\\":\\"Invalid API key \[key\]\\"\}\)/);
    assert.ok(!h.includes(SECRET) && !logs.join("\n").includes(SECRET), "the key is in what was said");
    feed.refuse = false;
    await until("the feed to let it in", () => (src.health() as Record<string, any>).streams.nba.state === "live");
  } finally {
    src.stop();
    await feed.close();
  }
});

function handSource(): PlaySource & { sink: PlaySink | null } {
  const self = { what: "novig" as const, sink: null as PlaySink | null, watch() {}, start(sink: PlaySink) { self.sink = sink; }, stop() {}, health: () => ({ feed: "by hand" }) };
  return self;
}

test("the recorder with the reference feed: the books' prices are lines of the game's file and are read back, they reach neither the live engine nor any figure of the replay, and the health says what the feed is doing", async () => {
  const feed = await standIn();
  const dir = tmp("recorder");
  let now = T0 + 10 * S;
  const hand = handSource();
  const rec = new PlayRecorder({ dir, now: () => now, log: () => {}, sources: [hand], live: { tradable: ["kalshi", "polymarket_us"], minUsd: 0 }, optic: { key: SECRET, books: ["Pinnacle"], problem: null, base: feed.url } });
  const events: LiveEvent[] = [];
  rec.live!.listen((e) => void events.push(e));
  try {
    rec.watch([GAME], now);
    rec.start();
    await until("the stream", () => feed.streams.length === 1);
    // three venues agree on Cleveland at 55 to 57, read twice
    const venues = (): void => {
      for (const v of ["kalshi", "polymarket_us", "novig"] as Venue[]) {
        hand.sink!.quote(v, KEY, "away", now, 0, { bidCents: 55, bidQty: 100, askCents: 57, askQty: 100 });
        hand.sink!.quote(v, KEY, "home", now, 0, { bidCents: 43, bidQty: 100, askCents: 45, askQty: 100 });
        hand.sink!.read(v, KEY, now, 20, "p");
      }
    };
    venues();
    now += S;
    venues();
    // the book has Cleveland far from where the venues have it: -400 is 80 cents. Were a book a venue, this would be a signal
    feed.say("odds", { data: [odd("Pinnacle", "CLE", -400, now - 150), odd("Pinnacle", "CHA", 320, now - 150)] }, "9-0");
    const file = join(dir, "nba_CLE_CHA_2026-11-09.play.jsonl");
    const lines = (): string => {
      rec.record.flush();
      try {
        return readFileSync(file, "utf8");
      } catch {
        return "";
      }
    };
    await until("the books' prices on file", () => lines().includes('["r","pinnacle","h"'));
    now += 11 * S;
    feed.say("ping", "x");
    await until("a line saying the stream was heard", () => lines().includes('["rk",'));
    venues();
    feed.end();
    await until("the hole on file", () => lines().includes('["rh",'));
    const text = lines();
    assert.ok(text.includes(`{"k":"r","ms":${T0 + 10 * S},"fixture":"${FIX}","away":"Cleveland Cavaliers","home":"Charlotte Hornets","startMs":${T0}}`), text);
    assert.ok(text.includes(`["r","pinnacle","a",${T0 + 11 * S},${T0 + 11 * S - 150},8000]`), text);
    assert.ok(text.includes(`["r","pinnacle","h",${T0 + 11 * S},${T0 + 11 * S - 150},2381]`), text);
    assert.ok(text.includes(`["rh",${now},"the reference feed's stream: the feed closed the stream"]`), text);
    assert.ok(!text.includes(SECRET));

    // read back: the books' prices apart from the venues' books, and no line left unread
    const game = parsePlay(text);
    assert.equal(game.unread, 0);
    assert.deepEqual(game.ref.fixture, { ms: T0 + 10 * S, id: FIX, away: "Cleveland Cavaliers", home: "Charlotte Hornets", startMs: T0 });
    assert.deepEqual(game.ref.prices, { pinnacle: { away: [{ ms: T0 + 11 * S, bookMs: T0 + 11 * S - 150, price: 8000 }], home: [{ ms: T0 + 11 * S, bookMs: T0 + 11 * S - 150, price: 2381 }] } });
    assert.equal(game.ref.seen.length >= 1 && game.ref.holes.length === 1, true);
    // a price that came from the read of the prices as they stand carries a seventh element, and is read back as such
    const withRead = parsePlay(`${text.trimEnd()}\n${JSON.stringify(["r", "pinnacle", "a", T0 + 80 * S, T0 + 30 * S, 7500, 1])}\n`);
    assert.equal(withRead.unread, 0);
    assert.deepEqual(withRead.ref.prices.pinnacle.away.at(-1), { ms: T0 + 80 * S, bookMs: T0 + 30 * S, price: 7500, read: true });
    assert.deepEqual(Object.keys(game.quotes).sort(), ["kalshi", "novig", "polymarket_us"]);

    // nothing was sent, and the replay finds what it finds without the books' lines
    assert.deepEqual(events.filter((e) => e.type === "signal" || e.type === "gap"), []);
    const without = parsePlay(text.split("\n").filter((l) => !/^\["r[kh]?",|^\{"k":"r"/.test(l)).join("\n"));
    assert.deepEqual(analysePlay(game), analysePlay(without));

    const health = rec.health() as { feeds: Record<string, any> };
    assert.equal(health.feeds.reference.found, 1);
    assert.match(health.feeds.reference.feed, /A reference only: in no signal, gap or fair price/);
    assert.ok(!JSON.stringify(health).includes(SECRET));
  } finally {
    rec.stop();
    await feed.close();
  }
});
