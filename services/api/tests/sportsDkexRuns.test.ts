/**
 * DraftKings' finished games with their prices, and a rule set before the start run over one:
 * what is kept of a game and that nothing a rule does is lost in keeping it, which games the
 * record keeps, the ones that ship with the code, the engine's own page run over one, and the
 * same on the page made for DraftKings in the words of that page.
 *
 * Run: npx tsx --test tests/sportsDkexRuns.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SportsCollector } from "../src/sportsVenues/collector";
import { capsuleOfGame, type DkexGame } from "../src/sportsVenues/dkex";
import { DKEX_FEE, DKEX_RUNS_KEPT, DKEX_RUN_MIN_PRICES, DKEX_RUN_SEASON_MS, dkexRecordOf, dkexRunOf, dkexRunSide, dkexRunsListed, loadDkexRecord, sameDkexRecord, type DkexRecord } from "../src/sportsVenues/dkexRecord";
import { setAskOf, setRunHtml } from "../src/sportsVenues/draftkingsHtml";
import { runTicket, type FinishedSide, type RunAsk } from "../src/sportsVenues/standingRun";
import { LIMIT_LEVELS, LOCK_MAX_BID, LOCK_MIN_BID, lockPoints } from "../src/sportsVenues/tapeReplay";
import type { Side } from "../src/sportsVenues/types";
import { pageDom } from "./sportsPageDom";

const KEY = "draftkings-key-0123456789";
const INTERNAL = "internal-key-0123456789";
const MIN = 60_000;
const DAY = 86_400_000;
/** Nov 12, 2026, 8:15 PM EST */
const START = Date.UTC(2026, 10, 13, 1, 15);

/**
 * A game as the files give one, from the away side's price each minute from the start, in whole
 * cents. Each minute both contracts trade at two prices a cent apart, so the lower of each is
 * read as a sale: the away side's at its price, the home side's at 99 less it. Every third
 * minute the away sale is printed twice. Half an hour before the start both trade at the first
 * minute's prices.
 */
function game(league: string, event: string, startMs: number, away: number[], winner: Side | null, names = { away: "NY Giants", home: "WAS Commanders" }): DkexGame {
  const symbols = { away: `${league}-WIN-FG-${event}-AAA`, home: `${league}-WIN-FG-${event}-HHH` };
  const prints: DkexGame["prints"] = [];
  const minute = (m: number, p: number, twice: boolean) => {
    const minuteMs = startMs + m * MIN;
    prints.push({ symbol: symbols.away, minuteMs, price: (p + 1) * 100, qty: 1000 }, { symbol: symbols.away, minuteMs, price: p * 100, qty: 1000 });
    if (twice) prints.push({ symbol: symbols.away, minuteMs, price: p * 100, qty: 500 });
    prints.push({ symbol: symbols.home, minuteMs, price: (100 - p) * 100, qty: 1000 }, { symbol: symbols.home, minuteMs, price: (99 - p) * 100, qty: 1000 });
  };
  minute(-30, away[0], false);
  away.forEach((p, m) => minute(m, p, m % 3 === 0));
  return { league, event, symbols, names, startMs, winner, prints };
}

/** NY Giants: 50 cents at the start, up a cent a minute to 70, then down two a minute to 6. */
const RISE_AND_FALL = [...Array.from({ length: 21 }, (_, i) => 50 + i), ...Array.from({ length: 32 }, (_, i) => 68 - 2 * i)];
/** A price that wanders, the same every run. */
function wander(seed: number, minutes: number): number[] {
  let x = seed;
  let p = 20 + (seed % 60);
  return Array.from({ length: minutes }, () => {
    x = (x * 1103515245 + 12345) % 2 ** 31;
    p = Math.max(2, Math.min(97, p + ((x >> 8) % 9) - 4));
    return p;
  });
}
const given = { builtAt: "2026-11-16T00:00:00.000Z", firstDay: "2026-11-01", lastDay: "2026-11-15", days: 15, exchange: { prints: 100, contracts: 1000, comboContracts: 10, winnerPrints: 90, winnerContracts: 900 }, listed: 20 };
const ask = (over: Partial<RunAsk> = {}): RunAsk => ({ n: "100", paid: "", limit: "50", back: true, hold: "0", ...over });

test("what is kept of a game: each side's prices in play, once within a minute, the last price paid before the start, and nothing a rule does is lost", () => {
  const g = game("NFL", "E1", START, RISE_AND_FALL, "home");
  const run = dkexRunOf(g)!;
  assert.deepEqual([run.event, run.league, run.names, run.startMs, run.winner, run.paid], ["NFL-E1", "nfl", { away: "NY Giants", home: "WAS Commanders" }, START, "home", { away: 51, home: 50 }]);
  // a trade read as a sale, a cent under: 49 at the start for the Giants, and 99 less the Giants' price, a cent under, for the other side
  assert.deepEqual(run.prices.away.slice(0, 6), [0, 49, 1, 50, 2, 51]);
  assert.deepEqual(run.prices.home.slice(0, 6), [0, 48, 1, 47, 2, 46]);
  // 53 minutes, one price each: the sale printed twice in a minute is kept once, and nothing from before the start
  assert.deepEqual([run.prices.away.length, run.prices.home.length], [106, 106]);
  assert.deepEqual(run.prices.away.slice(-2), [52, 5]);
  const side = dkexRunSide(run, "away");
  assert.deepEqual([side.label, side.team, side.won, side.winnerName, side.paidCents, side.points.t[0], side.points.bid[0], side.points.t.length], ["NY Giants v WAS Commanders", "NY Giants", false, "WAS Commanders", 51, START, 4900, 53]);

  // too thin on a side, or no result: not kept
  assert.equal(dkexRunOf(game("NFL", "E2", START, RISE_AND_FALL.slice(0, DKEX_RUN_MIN_PRICES - 1), "home")), null);
  assert.ok(dkexRunOf(game("NFL", "E2", START, RISE_AND_FALL.slice(0, DKEX_RUN_MIN_PRICES), "home")));
  assert.equal(dkexRunOf(game("NFL", "E3", START, RISE_AND_FALL, null)), null);
  // prices outside 5 to 95 cents are no price for a lock: a side that sat at 97 has none, so the game is not kept
  assert.equal(dkexRunOf(game("NFL", "E4", START, Array.from({ length: 40 }, () => 98), "away")), null);

  // every ticket, set every way, with no wait: the run over what is kept is the run over every trade of the game
  let hits = 0;
  for (const seed of [3, 11, 29, 47, 71, 97]) {
    const wild = game("NBA", `W${seed}`, START, wander(seed, 150), seed % 2 ? "away" : "home");
    const kept = dkexRunOf(wild, DKEX_FEE, 1);
    if (!kept) continue;
    const c = capsuleOfGame(wild);
    for (const s of ["away", "home"] as const) {
      const whole: FinishedSide = { ...dkexRunSide(kept, s), points: lockPoints(c.book[s], c.trades[s], DKEX_FEE).points };
      assert.ok(whole.points.t.length >= kept.prices[s].length / 2);
      for (const [t, bid] of kept.prices[s].reduce<number[][]>((rows, v, i) => (i % 2 ? rows[rows.length - 1].push(v) : rows.push([v]), rows), [])) assert.ok(t >= 0 && bid * 100 >= LOCK_MIN_BID && bid * 100 <= LOCK_MAX_BID);
      for (const paid of ["", "20", "35", "50", "65", "80"])
        for (const limit of ["0", ...LIMIT_LEVELS.map(String)])
          for (const back of [true, false]) {
            const a = runTicket(dkexRunSide(kept, s), ask({ paid, limit, back }), DKEX_FEE, null);
            const b = runTicket(whole, ask({ paid, limit, back }), DKEX_FEE, null);
            const minuteOf = (r: typeof a) => (r.hit ? { ...r.hit, atMs: Math.floor(r.hit.atMs / MIN) } : null);
            assert.deepEqual([a.error, minuteOf(a), a.withCents, a.heldCents], [b.error, minuteOf(b), b.withCents, b.heldCents], `${seed} ${s} paid ${paid} limit ${limit} back ${back}`);
            if (a.hit) hits += 1;
          }
    }
  }
  assert.ok(hits > 100, `${hits} rules met`);
});

test("a rule run over a kept game: stake back first when the price rises, the limit when it does not, a wait that closes lower, and what cannot be set", () => {
  const run = dkexRunOf(game("NFL", "E1", START, RISE_AND_FALL, "home"))!;
  const giants = dkexRunSide(run, "away");
  // 100 at 51 cents and 2 cents each: $53.00. Stake back wants 67 cents after the fee, a price of 69: 20 minutes in.
  const both = runTicket(giants, ask(), DKEX_FEE, null);
  assert.deepEqual([both.contracts, both.paidCents, both.stakeCents, both.back, both.limit], [100, 51, 5300, { atCents: 69, contracts: "79.11", returnsCents: 5300 }, { percent: 50, atCents: 28, keepsCents: 2600 }]);
  assert.deepEqual(both.hit, { kind: "back", atMs: START + 20 * MIN, bidCents: 69, contracts: 79.11, minPriceCents: 67, cashCents: 5300 });
  assert.deepEqual([both.won, both.heldCents, both.withCents], [false, 0, 5300]);
  // the limit alone: half of $53.00 is 26.5 cents a contract after the fee, a price of 28 or less. The first is 27, 41 minutes in: $25.00.
  const limit = runTicket(giants, ask({ back: false }), DKEX_FEE, null);
  assert.deepEqual([limit.hit, limit.withCents, limit.noWait], [{ kind: "close", atMs: START + 41 * MIN, bidCents: 27, contracts: 100, minPriceCents: 25, cashCents: 2500 }, 2500, null]);
  // a wait of five minutes on a price that keeps falling closes five minutes later and lower, and the page says what no wait did
  const waited = runTicket(giants, ask({ back: false, hold: "300" }), DKEX_FEE, null);
  assert.deepEqual([waited.hit?.atMs, waited.hit?.bidCents, waited.withCents, waited.noWait], [START + 46 * MIN, 17, 1500, { atMs: START + 41 * MIN, bidCents: 27, cashCents: 2500, withCents: 2500 }]);
  // the other side won: its limit was met while the Giants were up, and cost the win
  const other = runTicket(dkexRunSide(run, "home"), ask(), DKEX_FEE, null);
  assert.deepEqual([other.paidCents, other.hit?.kind, other.hit?.bidCents, other.won, other.heldCents, other.withCents], [50, "close", 28, true, 10_000, 2600]);
  // nothing asked for, and a ticket nothing fits
  assert.ok(runTicket(giants, ask({ back: false, limit: "0" }), DKEX_FEE, null).error);
  assert.ok(runTicket(giants, ask({ paid: "90", limit: "0" }), DKEX_FEE, null).error);
  // a ticket bought high: stake back is out of reach, the limit is still set
  const high = runTicket(giants, ask({ paid: "90" }), DKEX_FEE, null);
  assert.deepEqual([high.error, high.back, high.limit?.atCents], [undefined, null, 48]);
});

test("the games the record keeps: the latest of each league from the last two weeks, latest first, thin games and finished seasons left out, and a record without them still read", () => {
  const paths = (n: number) => wander(n, 60).map((p) => Math.max(10, Math.min(90, p)));
  const nfl = Array.from({ length: DKEX_RUNS_KEPT + 2 }, (_, i) => game("NFL", `N${i}`, START + i * DAY, paths(i + 1), i % 2 ? "away" : "home"));
  const thin = game("NFL", "THIN", START + 9 * DAY, RISE_AND_FALL.slice(0, 5), "home");
  const mlb = game("MLB", "M1", START - DKEX_RUN_SEASON_MS + 8 * DAY, paths(40), "away");
  const nhlOld = game("NHL", "H0", START - DKEX_RUN_SEASON_MS, paths(42), "away");
  const nhl = game("NHL", "H1", START - DKEX_RUN_SEASON_MS + 10 * DAY, paths(41), "home");
  const rec = dkexRecordOf([nhlOld, mlb, nhl, ...nfl, thin], given);
  // the two weeks are counted back from the latest game of all, the thin one included: MLB's last game is before them, and so is the NHL's earlier one
  assert.deepEqual(rec.runs!.map((r) => r.event), ["NFL-N7", "NFL-N6", "NFL-N5", "NFL-N4", "NFL-N3", "NFL-N2", "NHL-H1"]);
  assert.equal(rec.report.all.games, nfl.length + 4);
  assert.deepEqual(rec.report.games, []);
  // listed: the leagues in the order given, then the rest by name, the latest game first
  assert.deepEqual(dkexRunsListed(rec.runs!, ["nhl", "nfl"]).map((r) => r.event).slice(0, 3), ["NHL-H1", "NFL-N7", "NFL-N6"]);
  assert.deepEqual(dkexRunsListed(rec.runs!, []).map((r) => r.event).slice(0, 2), ["NFL-N7", "NFL-N6"]);

  // through the file and back
  const dir = mkdtempSync(join(tmpdir(), "dkex-runs-"));
  writeFileSync(join(dir, "record.json"), JSON.stringify(rec));
  const read = loadDkexRecord(join(dir, "record.json"))!;
  assert.deepEqual(read.runs, rec.runs);
  assert.ok(sameDkexRecord(read, { ...rec, builtAt: "another day" }));
  // a game more is a change, so the file is written again
  assert.ok(!sameDkexRecord(rec, { ...rec, runs: rec.runs!.slice(1) }));
  // a record written before games were kept: read as it is, with none to run
  const { runs: _none, ...old } = rec;
  writeFileSync(join(dir, "old.json"), JSON.stringify(old));
  assert.equal(loadDkexRecord(join(dir, "old.json"))!.runs, undefined);
  assert.equal(setAskOf([], undefined), null);
});

test("the games that ship with the code: a few of each league from the last two weeks, each whole enough to run, and small", () => {
  const rec = loadDkexRecord()!;
  const runs = rec.runs ?? [];
  assert.ok(runs.length >= 1, "a record with no game to run shows no demo");
  const perLeague = new Map<string, number>();
  for (const r of runs) perLeague.set(r.league, (perLeague.get(r.league) ?? 0) + 1);
  assert.ok([...perLeague.values()].every((n) => n <= DKEX_RUNS_KEPT));
  assert.ok([...perLeague.keys()].every((l) => rec.report.byLeague[l]), [...perLeague.keys()].join(" "));
  const latest = Math.max(...runs.map((r) => r.startMs));
  for (const r of runs) {
    assert.ok(r.winner === "away" || r.winner === "home");
    assert.ok(r.startMs <= Date.parse(`${rec.lastDay}T00:00:00Z`) + 2 * DAY && r.startMs > latest - DKEX_RUN_SEASON_MS - DAY, r.event);
    for (const s of ["away", "home"] as const) {
      const flat = r.prices[s];
      assert.ok(flat.length % 2 === 0 && flat.length >= 2, r.event);
      for (let i = 0; i < flat.length; i += 2) {
        assert.ok(flat[i] >= 0 && (i === 0 || flat[i] >= flat[i - 2]), `${r.event}: minutes from the start, in order`);
        assert.ok(flat[i + 1] * 100 >= LOCK_MIN_BID && flat[i + 1] * 100 <= LOCK_MAX_BID, `${r.event}: a price a lock is taken at`);
        assert.ok(i === 0 || flat[i] !== flat[i - 2] || flat[i + 1] !== flat[i - 1], `${r.event}: a price is kept once within a minute`);
      }
      assert.ok(r.paid[s] >= 0 && r.paid[s] < 100);
      // every side runs: with the price paid before the start where there was one, both rules asked for
      const run = runTicket(dkexRunSide(r, s), ask({ paid: r.paid[s] > 0 ? "" : "50" }), rec.fee, rec.report.all);
      assert.ok(run.error || run.contracts === 100, r.event);
      if (run.hit) assert.ok(run.hit.atMs >= r.startMs && run.withCents > 0);
    }
  }
  // the button commits this file every day: the games kept stay a small part of it
  assert.ok(JSON.stringify(runs).length < 150_000, `${JSON.stringify(runs).length} bytes of games`);
});

interface Out {
  status: number;
  body: string;
}

test("the pages: the engine's own page run over a DraftKings game, and the page made for DraftKings with a ticket set once on one, in its own words", () => {
  const dir = mkdtempSync(join(tmpdir(), "sv-dk-runs-"));
  const first = game("NFL", "E1", START, RISE_AND_FALL, "home");
  const later = game("NBA", "B1", START + DAY, RISE_AND_FALL.map((p) => 100 - p), "away", { away: "BOS Celtics", home: "LA Lakers" });
  const rec: DkexRecord = dkexRecordOf([first, later], given);
  const recordPath = join(dir, "record.json");
  writeFileSync(recordPath, JSON.stringify(rec));
  const make = (path: string, data = "data") => new SportsCollector({ dataDir: join(dir, data), log: () => {}, readGames: async () => [], tape: { seedDir: null }, audienceKeys: { internal: INTERNAL, draftkings: KEY }, hostKeys: ["host-key"], dkexRecordPath: path });
  const collector = make(recordPath);
  const getFrom = (c: SportsCollector, path: string): Out => {
    const out: Out = { status: 0, body: "" };
    const res = { writeHead: (status: number) => ((out.status = status), res), end: (body: string) => (out.body = body) } as unknown as ServerResponse;
    assert.ok(c.audience({} as IncomingMessage, res, new URL(path, "http://localhost")), path);
    return out;
  };
  const get = (path: string) => getFrom(collector, path).body;

  // the engine's page: DraftKings' games in the list beside our own, the NFL first, and a link that runs the latest on the team that lost
  const engine = get(`/lockin/engine?k=${INTERNAL}`);
  assert.match(engine, /<h2 id="run">2 · Run one over a finished game<\/h2>/);
  assert.deepEqual([...engine.matchAll(/<option value="(dk:[^"]+)"/g)].map((m) => m[1]), ["dk:NFL-E1|away", "dk:NFL-E1|home", "dk:NBA-B1|away", "dk:NBA-B1|home"]);
  assert.match(engine, /<optgroup label="DraftKings, from its daily files"><option value="dk:NFL-E1\|away">Nov 12, 8:15 PM ET · NFL · NY Giants v WAS Commanders · NY Giants to win<\/option>/);
  assert.ok(!engine.includes("Our own record of Crypto.com"), "no game of our own on this record, so no group for them");
  assert.match(engine, /<b>DraftKings\.<\/b> Its latest games are in the same list, read from the files its exchange publishes each day, through Nov 15\./);
  assert.match(engine, new RegExp(`<a href="/lockin/engine\\?k=${INTERNAL}&amp;run=dk%3ANFL-E1%7Caway#run">Run the latest one</a>`));
  assert.ok(!engine.includes("On DraftKings this runs on finished games only"), "nothing is run until a game is asked for");
  const ran = get(`/lockin/engine?k=${INTERNAL}&run=${encodeURIComponent("dk:NFL-E1|away")}&n=100&back=0&limit=50&hold=300`);
  assert.match(ran, /<option value="dk:NFL-E1\|away" selected>/);
  assert.match(ran, /<h3>NY Giants to win · NY Giants v WAS Commanders<\/h3>/);
  assert.match(ran, /Bought before the start: 100 contracts at 51¢, \$53\.00 with the fee\. 53 prices of this side in play in DraftKings' files, each a trade counted a cent under\./);
  assert.match(ran, /Loss limit at 50% of the stake: 28¢ or less closes it for about \$26\.00, once the price has stayed there 5 minutes\./);
  assert.match(ran, /<b>46 min into the game<\/b> \([^)]+\) the price is 17¢\. The engine signals: <b>close<\/b>, sell 100 at no less than 15¢\. Filled at the price that was there: <b>\$15\.00<\/b> after the fee\./);
  assert.match(ran, /<b>With no wait<\/b> the ticket closes 41 min into the game at 27¢ for \$25\.00, and ends the night at \$25\.00\./);
  assert.match(ran, /WAS Commanders won\. Held to the end with nothing set: <b>\$0\.00<\/b>\. With the instruction: <b>\$15\.00<\/b>\./);
  assert.match(ran, /<b>On DraftKings this runs on finished games only\.<\/b> Its exchange publishes no price of the moment/);
  // a game that is not in the record runs nothing, and breaks nothing
  assert.ok(!get(`/lockin/engine?k=${INTERNAL}&run=${encodeURIComponent("dk:NFL-NONE|away")}`).includes('<div class="opt">'));
  for (const page of [engine, ran]) assert.ok(!page.includes("—"));

  // the page made for DraftKings: with nothing asked it opens on the first game listed and the team that lost it
  const html = get(`/draftkings?k=${KEY}`);
  assert.match(html, /<h4 id="set">Try it on one of DKeX's latest games<\/h4>/);
  assert.ok(html.indexOf("<h3>Set once, not watched for</h3>") < html.indexOf('id="set"') && html.indexOf('id="set"') < html.indexOf("<h3>Choices that fit the ticket</h3>"));
  assert.match(html, new RegExp(`<form method="get" action="/draftkings#set" class="ask"><input type="hidden" name="k" value="${KEY}">`));
  assert.match(html, /<optgroup label="NFL"><option value="NFL-E1\|away" selected>NY Giants to win · NY Giants v WAS Commanders · Nov 12, 8:15 PM ET<\/option><option value="NFL-E1\|home">WAS Commanders to win/);
  assert.match(html, /<optgroup label="NBA"><option value="NBA-B1\|away">BOS Celtics to win · BOS Celtics v LA Lakers/);
  assert.match(html, /name="gn" [^>]*value="100"/);
  assert.match(html, /name="gp" [^>]*value="" placeholder="51"/);
  assert.match(html, /<h3>NY Giants to win<\/h3>\n<p class="dim">NFL · NY Giants v WAS Commanders · started Nov 12, 8:15 PM ET<\/p>/);
  assert.match(html, /Bought before the start: 100 contracts at 51¢\. That is <b>\$53\.00<\/b> with the fee\./);
  assert.match(html, /<b>Stake back:<\/b> when the price reaches 69¢, \$53\.00 comes back in cash and 20\.89 contracts keep riding\. <b>Loss limit:<\/b> at half of what was paid\. When the price falls to 28¢, the ticket is closed for about \$26\.00 and does not ride to \$0\.00\./);
  assert.match(html, /<b>20 min into the game<\/b> the contract trades at 70¢, counted a cent lower at 69¢\. The stake comes back there: <b>\$53\.00<\/b> in cash, and 20\.89 contracts keep riding\./);
  assert.match(html, /<b>NY Giants lost\.<\/b> Held to the end with nothing set: <b class="bad">\$0\.00<\/b>\. With what was set: <b class="ok">\$53\.00<\/b>\./);
  assert.match(html, /2 games are listed: the latest 6 of each league from the last two weeks that traded enough in play to follow\./);

  // the limit alone, on the same ticket; the team that won, whose limit cost the win; a level picked; the ticket's own price
  const set = (q: string) => get(`/draftkings?k=${KEY}&${q}`);
  const limit = set(`g=${encodeURIComponent("NFL-E1|away")}&gn=100&gb=0&gl=50`);
  assert.match(limit, /<b>41 min into the game<\/b> the contract trades at 28¢, counted a cent lower at 27¢\. The loss limit closes the ticket there: <b>\$25\.00<\/b> back in cash\./);
  assert.match(limit, /With what was set: <b class="ok">\$25\.00<\/b>\./);
  const block = (view: string) => view.slice(view.indexOf('id="set"'), view.indexOf("<h3>Choices that fit the ticket</h3>"));
  assert.ok(block(html).includes("<b>Stake back:</b>") && !block(limit).includes("<b>Stake back:</b>"));
  assert.match(limit, /<option value="0" selected>not set<\/option>/);
  const won = set(`g=${encodeURIComponent("NFL-E1|home")}&gn=100&gb=1&gl=50`);
  assert.match(won, /<option value="NFL-E1\|home" selected>/);
  assert.match(won, /<b>WAS Commanders won\.<\/b> Held to the end with nothing set: <b>\$100\.00<\/b>\. With what was set: <b>\$26\.00<\/b>\. It cost \$74\.00 of the win\./);
  const third = set(`g=${encodeURIComponent("NFL-E1|away")}&gn=10&gp=60&gb=0&gl=33`);
  assert.match(third, /Bought before the start: 10 contracts at 60¢\. That is <b>\$6\.20<\/b> with the fee\./);
  assert.match(third, /<b>Loss limit:<\/b> at a third of what was paid\. When the price falls to 22¢/);
  assert.match(third, /<option value="33" selected>a third of what was paid<\/option>/);
  // what cannot be set is said in the page's words, never the engine's
  assert.match(set(`g=${encodeURIComponent("NFL-E1|away")}&gb=0&gl=0`), /<p class="lead">Nothing is set\. Choose stake back, a loss limit, or both\.<\/p>/);
  assert.match(set(`g=${encodeURIComponent("NFL-E1|away")}&gp=90&gl=0`), /Stake back is out of reach on a ticket bought at 90¢: the stake cannot come back with part of the position left riding\. A loss limit can still be set on it\./);
  assert.match(set(`g=${encodeURIComponent("NFL-E1|away")}&gp=90`), /<b>Stake back:<\/b> out of reach on this ticket at the price paid\. <b>Loss limit:<\/b> at half of what was paid\. When the price falls to 48¢/);
  // a game that is not listed opens the first one; the card's ticket is carried through the form and the other way
  assert.match(set("g=NFL-NONE%7Chome"), /<option value="NFL-E1\|away" selected>/);
  assert.match(set(`n=250&paid=40&price=70&g=${encodeURIComponent("NBA-B1|home")}`), /<input type="hidden" name="n" value="250"><input type="hidden" name="paid" value="40"><input type="hidden" name="price" value="70">/);
  assert.match(set(`n=250&paid=40&price=70&g=${encodeURIComponent("NBA-B1|home")}`), /Position <b>250 contracts at 40¢<\/b>/);

  // the same rules as the rest of that page: its own words, no other venue, nothing of how it is done, and no id on two elements
  for (const [name, view] of Object.entries({ html, limit, won, third })) {
    assert.ok(!view.includes("—"), name);
    assert.equal(/Kalshi|Polymarket|Novig|ProphetX|Crypto\.com|Prospect|\/lockin|\/prospect|internal/i.exec(view), null, name);
    const held = /\bsell|\bsold\b|\bsale|\bbids?\b|taker|\bAPI\b|stop order|resting|webhook|signal|engine|another exchange|other exchange|live_back|pre_wide/i.exec(view.replace(/Time &amp; Sales/g, ""));
    assert.equal(held, null, held ? `${name}: the page says "${held[0]}"` : "");
    // the shares a lock is sized by: the rest of the page counts in percent, this block never does
    assert.ok(!block(view).includes("%"), name);
    assert.equal(/\byou\b|\byour\b/i.exec(view.replace(/<script>[\s\S]*?<\/script>/g, "")), null, name);
    assert.ok(!/to close|closed at/.test(view), name);
    assert.deepEqual(pageDom(view).duplicates(), [], `${name}: an id on two elements`);
  }

  // the card alone, for what the page cannot say of a run: a rule never met, and no ticket before the start
  const run = dkexRunOf(first)!;
  const never = runTicket(dkexRunSide(run, "home"), ask({ paid: "30", back: false, limit: "33" }), DKEX_FEE, null);
  assert.equal(never.hit, null);
  assert.match(setRunHtml(never, { back: false, limit: 33 }, "NFL"), /<p>No price of the game met what was set\. The ticket rode to the end as it was\.<\/p>\n<p class="then"><b>WAS Commanders won\.<\/b> Held to the end with nothing set: <b>\$100\.00<\/b>\. With what was set: <b>\$100\.00<\/b>\.<\/p>/);
  const unpriced = runTicket({ ...dkexRunSide(run, "away"), paidCents: 0 }, ask(), DKEX_FEE, null);
  assert.match(setRunHtml(unpriced, { back: true, limit: 50 }, "NFL"), /No ticket on this team was bought before the start, so there is no price to begin from\. Put in what was paid per contract\./);

  // a record with no games kept: the engine's list has none of DraftKings', and its page has no such block
  const { runs: _none, ...old } = rec;
  const oldPath = join(dir, "old.json");
  writeFileSync(oldPath, JSON.stringify(old));
  const before = make(oldPath, "before");
  assert.ok(!getFrom(before, `/lockin/engine?k=${INTERNAL}`).body.includes("DraftKings"));
  const plain = getFrom(before, `/draftkings?k=${KEY}`).body;
  assert.ok(!plain.includes('id="set"') && plain.includes("<h3>Set once, not watched for</h3>"));
  collector.stop();
  before.stop();
});
