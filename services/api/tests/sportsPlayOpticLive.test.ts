/**
 * The reference feed against OpticOdds itself. Run by hand on a machine that holds the key:
 *
 *   OPTIC_LIVE=1 TEST_FILTER=sportsPlayOpticLive node scripts/run-tests.mjs
 *
 * Skipped unless OPTIC_LIVE is set and a key is in the environment (OPTIC_ODDS_KEY), so the
 * suite never reaches the feed by itself. Read-only: it lists games and listens to prices.
 * The key is sent in a header, and nothing printed here carries it.
 *
 *   OPTIC_LIVE_SEC      how long the stream is listened to (90)
 *   OPTIC_LIVE_LEAGUES  the leagues tried, commas between (nba,nhl,nfl)
 *   OPTIC_LIVE_BOOKS    the books asked for, in place of the service's own
 */

import assert from "node:assert/strict";
import test from "node:test";

import { LEAGUE_TEMPLATES } from "../src/eventCollar/crossVenue/resolutionWhitelist";
import { clubFor } from "../src/eventCollar/crossVenue/venueBooks";
import { OPTIC_LEAGUE, OPTIC_URL, OpticOddsPlay, opticFixturesOf, opticFromEnv, type OpticFixture, type RefSink } from "../src/sportsVenues/opticOdds";
import type { Game } from "../src/sportsVenues/types";

const settings = opticFromEnv({ ...process.env, ...(process.env.OPTIC_LIVE_BOOKS ? { SPORTS_PLAY_OPTIC_BOOKS: process.env.OPTIC_LIVE_BOOKS } : {}) });
const on = Boolean(process.env.OPTIC_LIVE && settings.key);
const KEY = settings.key ?? "";
const LEAGUES = (process.env.OPTIC_LIVE_LEAGUES ?? "nba,nhl,nfl").split(",").map((l) => l.trim()).filter((l) => OPTIC_LEAGUE[l]);
const LISTEN_MS = Math.max(20, Number(process.env.OPTIC_LIVE_SEC) || 90) * 1000;
const say = (line: string): void => console.log(`# ${line.split(KEY || "\u0000").join("[key]")}`);
const quantile = (xs: number[], q: number): number => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))];

async function fixturesOf(league: string): Promise<OpticFixture[]> {
  const rows: OpticFixture[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const res = await fetch(`${OPTIC_URL}/fixtures/active?${new URLSearchParams({ league: OPTIC_LEAGUE[league].league, page: String(page) })}`, { headers: { "x-api-key": KEY } });
    assert.equal(res.status, 200, `/fixtures/active for ${league} answered ${res.status}`);
    const body = (await res.json()) as { has_more?: boolean };
    rows.push(...opticFixturesOf(body));
    if (body.has_more !== true) break;
  }
  return rows;
}

test("against OpticOdds: every game it lists in our leagues names two clubs we know, and the reader finds each game, hears its stream, and writes each book's price of each club", { skip: on ? false : "set OPTIC_LIVE=1 with OPTIC_ODDS_KEY in the environment to run this against the feed", timeout: LISTEN_MS + 120_000 }, async () => {
  const now = Date.now();
  const games: Game[] = [];
  for (const league of LEAGUES) {
    const template = LEAGUE_TEMPLATES.find((t) => t.league === league)!;
    const rows = await fixturesOf(league);
    const soon = rows.filter((f) => f.startMs > now - 4 * 3_600_000 && f.startMs < now + 36 * 3_600_000);
    const unknown = rows.filter((f) => !clubFor(template, f.away) || !clubFor(template, f.home));
    say(`${league}: ${rows.length} games listed, ${soon.length} from four hours ago to 36 hours on; clubs not known to us: ${unknown.length ? unknown.slice(0, 6).map((f) => `${f.away} @ ${f.home}`).join("; ") : "none"}`);
    // exhibition games and all-star sides are not clubs of ours; a game of the next day and a half must be
    assert.deepEqual(soon.filter((f) => unknown.includes(f)).map((f) => `${f.away} @ ${f.home}`), [], `${league}: a game about to be played names a club we do not know`);
    for (const f of soon) {
      const awayName = clubFor(template, f.away) as string;
      const homeName = clubFor(template, f.home) as string;
      const key = `${league}:${f.away.replace(/[^A-Za-z]/g, "").slice(0, 6).toUpperCase()}:${f.home.replace(/[^A-Za-z]/g, "").slice(0, 6).toUpperCase()}:${new Date(f.startMs).toISOString().slice(0, 10)}`;
      games.push({ key, league, awayCode: "", homeCode: "", awayName, homeName, startsAt: new Date(f.startMs).toISOString(), startSource: "venue", listings: [] });
    }
  }
  const watch = games.slice(0, 20);
  assert.ok(watch.length > 0, "the feed lists no game of ours in the next day and a half: nothing to listen to");

  const got: Array<{ key: string; book: string; side: string; ms: number; bookMs: number; price: number; read?: true }> = [];
  const holes: string[] = [];
  let heard = 0;
  const to: RefSink = {
    game: () => {},
    price: (key, book, side, p) => void got.push({ key, book, side, ...p }),
    heard: () => void (heard += 1),
    hole: (_key, _ms, why) => void holes.push(why),
  };
  const logs: string[] = [];
  const src = new OpticOddsPlay({ key: KEY, books: settings.books, to, log: (l) => void logs.push(l), checkMs: 30_000 });
  src.watch(watch);
  src.start();
  let h: Record<string, any>;
  let dropped: string[] = [];
  try {
    await new Promise((r) => setTimeout(r, LISTEN_MS));
    // as it stands while it is still listening: stopping says a hole for each game, which is not a drop
    h = src.health() as Record<string, any>;
    dropped = [...holes];
  } finally {
    src.stop();
  }
  const text = JSON.stringify(h);
  assert.ok(!text.includes(KEY) && !logs.join("\n").includes(KEY), "the key is in what was said");
  say(`books asked for: ${settings.books.join(", ")}`);
  say(`games ${h.games}, found ${h.found}${h.notFoundInTheFeed ? `, not found: ${h.notFoundInTheFeed.join(", ")}` : ""}`);
  for (const [league, s] of Object.entries(h.streams as Record<string, Record<string, unknown>>)) say(`stream ${league}: ${s.state}, connects ${s.connects}, drops ${s.drops}${s.lastError ? `, last error: ${s.lastError}` : ""}`);
  say(`counts: ${JSON.stringify({ prices: h.prices, offTheBoard: h.offTheBoard, laterAtTheCheck: h.laterAtTheCheck, olderThanHeld: h.olderThanHeld, notAGameRead: h.notAGameRead, notABookAsked: h.notABookAsked, clubNotKnown: h.clubNotKnown, otherEvents: h.otherEvents, checks: h.checks, checksFailed: h.checksFailed, looks: h.looks, looksFailed: h.looksFailed })}${h.lastOtherEvent ? `; last other event: ${h.lastOtherEvent}` : ""}${h.lastError ? `; last error: ${h.lastError}` : ""}`);
  say(`heard from ${heard} times; holes while listening: ${dropped.length ? [...new Set(dropped)].join(" | ") : "none"}`);
  if (h.noPriceYetFrom) say(`asked for and no price yet from: ${h.noPriceYetFrom.join(", ")}`);
  const books = [...new Set(got.map((g) => g.book))].sort();
  for (const book of books) {
    const of = got.filter((g) => g.book === book);
    // only a price heard on the stream says how late it reached us: one read as it stood may be minutes old
    const late = of.filter((g) => !g.read && g.bookMs > 0).map((g) => g.ms - g.bookMs);
    say(`${book}: ${of.length} prices over ${new Set(of.map((g) => g.key)).size} games (${of.filter((g) => !g.read).length} heard on the stream, ${of.filter((g) => g.read).length} read as they stood), ${of.filter((g) => g.price === 0).length} off the board; ${late.length ? `on the stream, arrival less the feed's stamp, ms: least ${Math.min(...late)}, middle ${quantile(late, 0.5)}, 90th in 100 ${quantile(late, 0.9)}` : "none heard on the stream, so no measure of delay"}`);
  }
  // one game as written, both clubs at each book: the two prices add to a little over $1, the book's margin
  const first = watch.find((g) => got.some((x) => x.key === g.key));
  if (first) {
    for (const book of books) {
      const last = (side: string): number => [...got].reverse().find((x) => x.key === first.key && x.book === book && x.side === side)?.price ?? 0;
      say(`${first.awayName} @ ${first.homeName} at ${book}: away ${last("away") / 100}c, home ${last("home") / 100}c, together ${(last("away") + last("home")) / 100}c`);
      if (last("away") && last("home")) assert.ok(last("away") + last("home") > 9_900 && last("away") + last("home") < 11_500, `${book}: the two clubs' prices add to ${(last("away") + last("home")) / 100} cents`);
    }
  }
  assert.equal(h.found, h.games, "a game the feed lists was not found by the reader");
  assert.equal(h.looksFailed + h.checksFailed, 0, `a read failed: ${h.lastError}`);
  assert.ok(h.checks >= 1, "the prices as they stand were never read");
  assert.ok(Object.values(h.streams as Record<string, { state: string }>).every((s) => s.state === "live"), "a stream was not live at the end");
  assert.equal(dropped.length, 0, "a stream dropped while it was listened to");
  assert.ok(heard > 0, "nothing was heard on any stream");
  assert.equal(h.clubNotKnown, 0, "a price named a club the reader could not place");
  assert.ok(got.some((g) => g.price > 0), "no price of any book was written");
});
