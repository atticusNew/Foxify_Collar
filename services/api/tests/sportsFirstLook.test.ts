/**
 * A first look: the short page and the card sent to a reader not yet met, one for each exchange
 * there is a replay of. Each under a key of its own, the figures those of the replay, and no
 * word of the choices and rules the full pages name.
 *
 * Run: npx tsx --test tests/sportsFirstLook.test.ts
 */

import assert from "node:assert/strict";
import test from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AUDIENCES } from "../src/sportsVenues/audiences";
import { SportsCollector, sportsCollectorFromEnv } from "../src/sportsVenues/collector";
import { loadDkexRecord } from "../src/sportsVenues/dkexRecord";
import { FIRST_CARD_SIZE, FIRST_LOOK_HELD, cryptocomFirst, dkexFirst, firstCardOf, firstFigures, kalshiFirst, novigFirst, renderFirstCardHtml, renderFirstLookHtml, rotheraFirst, underdogFirst } from "../src/sportsVenues/firstLookHtml";
import { loadKalshiRecord } from "../src/sportsVenues/kalshiRecord";
import { loadNovigRecord } from "../src/sportsVenues/novigRecord";
import { contracts, num, pct, usd } from "../src/sportsVenues/replayHtml";
import { loadRotheraRecord } from "../src/sportsVenues/rotheraRecord";
import { loadUnderdogRecord } from "../src/sportsVenues/underdogRecord";
import { lockTallyOf, openTallyOf, parseCapsule, replayGame, sumReplays } from "../src/sportsVenues/tapeReplay";

const KEYS = {
  prospect: "reader-key-0123456789",
  internal: "internal-key-0123456789",
  draftkings: "draftkings-key-0123456789",
  novig: "novig-key-0123456789",
  "novig-first": "novig-first-key-0123456789",
  "draftkings-first": "draftkings-first-key-0123456789",
  "cryptocom-first": "cryptocom-first-key-0123456789",
  robinhood: "robinhood-key-0123456789",
  "robinhood-first": "robinhood-first-key-0123456789",
  "kalshi-first": "kalshi-first-key-0123456789",
  underdog: "underdog-key-0123456789",
  "underdog-first": "underdog-first-key-0123456789",
};
const FIRST = [
  { id: "novig-first", base: "/first/novig", keyEnv: "NOVIG_FIRST_KEY", exchange: "Novig", full: "/novig" },
  { id: "draftkings-first", base: "/first/draftkings", keyEnv: "DRAFTKINGS_FIRST_KEY", exchange: "DKeX", full: "/draftkings" },
  { id: "cryptocom-first", base: "/first/cryptocom", keyEnv: "CRYPTOCOM_FIRST_KEY", exchange: "Crypto.com's exchange", full: "/prospect" },
  { id: "robinhood-first", base: "/first/robinhood", keyEnv: "ROBINHOOD_FIRST_KEY", exchange: "Rothera", full: "/robinhood" },
  // a first look only: Kalshi has no full page
  { id: "kalshi-first", base: "/first/kalshi", keyEnv: "KALSHI_FIRST_KEY", exchange: "Kalshi", full: "" },
  { id: "underdog-first", base: "/first/underdog", keyEnv: "UNDERDOG_FIRST_KEY", exchange: "UDX", full: "/underdog" },
] as const;

const FEE = { theta: 0, flat: 2 };
const S = Date.parse("2026-11-12T00:00:00Z");
const MIN = 60_000;
const EVENT = "NBA-00001-261111-M";
let nextId = 0;
const trade = (side: "a" | "h", atMs: number, qty: string, price: string, buy: 0 | 1) => JSON.stringify(["t", side, atMs, qty, price, buy, String(1_794_000_000_000_000_000n + BigInt((nextId += 1)))]);
const book = (side: "a" | "h", atMs: number, bidCents: number, qty: number) => JSON.stringify(["b", side, atMs, bidCents, qty]);
/** One game on Crypto.com's exchange, the home side winning: a ticket on the away side that was ahead and lost, one on the home side that won. */
const GAME_LINES = [
  JSON.stringify({ k: "g", v: 1, event: EVENT, league: "nba", key: "nba:WAS:IND:2026-11-11", awayName: "Washington Wizards", homeName: "Indiana Pacers", startMs: S, symbols: { away: `NX.F.OPT.${EVENT}.O.1.1.20270731`, home: `NX.F.OPT.${EVENT}.O.1.2.20270731` } }),
  trade("a", S - 60 * MIN, "100", "0.48", 1),
  trade("h", S + 5 * MIN, "80", "0.40", 1),
  trade("a", S + 150 * MIN, "4", "0.02", 0),
  trade("h", S + 151 * MIN, "2", "0.99", 1),
  book("a", S + 20 * MIN, 60, 500),
  book("a", S + 40 * MIN, 66, 500),
  book("a", S + 50 * MIN, 55, 500),
  book("a", S + 70 * MIN, 70, 500),
  book("h", S + 30 * MIN, 45, 500),
  book("h", S + 45 * MIN, 60, 30),
  JSON.stringify({ k: "r", atMs: S + 300 * MIN, winner: "home", why: "test" }),
];

/** what a reader reads: the page without its style sheet and its tags */
const words = (html: string): string =>
  html
    .replace(/<style>[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/** Nothing of how the figures are produced, none of the words kept out of anything sent to a partner, and no em dash. */
const holdsBack = (html: string, what: string) => {
  const text = words(html);
  assert.equal(text.match(FIRST_LOOK_HELD), null, `${what}: ${text.match(FIRST_LOOK_HELD)?.[0]}`);
  // nor in the page's source: its style sheet, its class names (the company's mark is a drawing, not words)
  const source = html.replace(/<svg[\s\S]*?<\/svg>/g, " ");
  assert.equal(source.match(FIRST_LOOK_HELD), null, `${what}, in the source: ${source.match(FIRST_LOOK_HELD)?.[0]}`);
  assert.equal(text.match(/\byou\b|\byour\b|guarantee|risk-free|risk free|protect/i), null, what);
  assert.ok(!html.includes("—") && !html.includes("<script") && !html.includes("<form") && !html.includes('http-equiv="refresh"'), what);
  // no way from it to another page of the service
  assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), html.includes("mailto:") ? ["mailto:michael@atticustrade.com"] : [], what);
};

interface Out {
  status: number;
  body: string;
  headers: Record<string, string>;
}

test("the words a first look never uses are the ones the full pages use for what is held back", () => {
  for (const said of ["Stake back", "the whole stake", "a loss limit", "limits", "set once", "set in advance", "a rule", "half back", "take it all", "sells 78 contracts", "sold", "a sale", "the bid", "taker", "API", "floor", "cap"]) assert.match(said, FIRST_LOOK_HELD, said);
  for (const fine of ["Lock in", "takes cash now and keeps the rest riding", "finished at $0", "40%", "captured", "ahead at some point"]) assert.doesNotMatch(fine, FIRST_LOOK_HELD, fine);
});

test("a first look of Novig, of DKeX, of Rothera, of Kalshi and of UDX: the record's own figures with all of Lock in on every retail ticket, and nothing of how", () => {
  for (const [name, source, rec] of [
    ["Novig", novigFirst(loadNovigRecord()), loadNovigRecord()],
    ["DraftKings", dkexFirst(loadDkexRecord()), loadDkexRecord()],
    ["Robinhood", rotheraFirst(loadRotheraRecord()), loadRotheraRecord()],
    ["Kalshi", kalshiFirst(loadKalshiRecord()), loadKalshiRecord()],
    ["Underdog", underdogFirst(loadUnderdogRecord()), loadUnderdogRecord()],
  ] as const) {
    assert.ok(rec && source.report, name);
    const t = rec.report.all;
    const retail = openTallyOf(t, "all", "small");
    const both = lockTallyOf(t, "live_back_or_limit", "all", "small");
    const f = firstFigures(t);
    // the figures are the replay's: every ticket that finished at $0, less the ones that used Lock in first
    assert.deepEqual([f.zero, f.zeroWith, f.kept, f.used, f.traded, f.gaveUp], [retail.lost, retail.lost - both.lost, both.lostCash, both.n, both.sold, both.wonGaveUp]);
    assert.ok(f.zeroWith >= 0 && f.zeroWith < f.zero / 10 && f.kept > 0 && f.kept < retail.lostStake && f.lostUsed + f.wonUsed === f.used);
    // the leagues add up to the whole
    assert.equal(Object.values(rec.report.byLeague).reduce((n, l) => n + firstFigures(l).kept, 0), f.kept);

    const input = { audience: { name, short: name, base: `/first/${name.toLowerCase()}` }, key: "k", ...source };
    const html = renderFirstLookHtml(input);
    const text = words(html);
    const ex = source.venue.exchange;
    assert.ok(html.includes(`<title>Lock in on ${ex} · a first look</title>`) && text.includes(`Prepared for ${name} by Atticus`), name);
    assert.ok(text.includes(`Across ${num(t.games)} games on ${ex}, ${pct(f.zero, retail.n)} of retail tickets on a team to win finished at $0, and ${pct(retail.lostAheadEver, f.zero)} of those were ahead at some point in the game. With Lock in on the same tickets, ${pct(f.zeroWith, retail.n)} finish at $0.`), name);
    assert.ok(text.includes(`With Lock in they keep ${usd(f.kept)}.`) && text.includes(`${num(Math.round(f.used / 10))} orders`) && text.includes(`${contracts(f.traded / 10)} contracts on ${ex}`), name);
    assert.equal(html.includes(`<b class="long">${usd(f.kept)}</b>`), usd(f.kept).length > 11, name);
    assert.equal(html.includes(`<small>Kept by customers whose team lost</small><b>${usd(f.kept)}</b>`), usd(f.kept).length <= 11, name);
    // what it costs the winners is said, and that the figures are of all of Lock in on every ticket
    assert.ok(text.includes(`The ${num(f.wonUsed)} tickets that used it and went on to win collect ${usd(f.gaveUp)} less than by riding to the end.`), name);
    assert.ok(text.includes("counted with Lock in on every retail ticket") && text.includes("Lock in is more than that one button, and the figures on this page count all of it. The rest is not described here."), name);
    assert.ok(text.includes(`For ${name} it is one more order on its own exchange`) && text.includes("Atticus takes no side of it."), name);
    assert.ok(text.includes(`The same count on ${name.endsWith("s") ? `${name}'` : `${name}'s`} own records, where a customer can be told from every other trader.`), name);
    for (const l of Object.keys(rec.report.byLeague)) assert.ok(html.includes(`<td class="lbl">${source.venue.league(l).replace("&", "&amp;")}<small>`), `${name} ${l}`);
    holdsBack(html, name);

    const card = firstCardOf(input)!;
    assert.deepEqual(card, { exchange: ex, games: num(t.games), tickets: num(retail.n), span: source.span, zero: pct(f.zero, retail.n), ahead: pct(retail.lostAheadEver, f.zero), withLock: pct(f.zeroWith, retail.n), source: source.venue.source });
    const cardHtml = renderFirstCardHtml(card);
    assert.ok(cardHtml.includes(`.card{width:${FIRST_CARD_SIZE.width}px;height:${FIRST_CARD_SIZE.height}px;`));
    assert.match(cardHtml, new RegExp(`<div><b>${card.zero}</b><span>of retail tickets finished at \\$0</span></div>\\s*<div><b>${card.ahead}</b><span>of those were ahead at some point in the game</span></div>\\s*<div class="with"><b>${card.withLock}</b><span>finish at \\$0 with Lock in on the same tickets</span></div>`));
    // signed with the company's mark, bottom right, and not its name in type
    assert.match(cardHtml, /Nothing is simulated\.<\/span><svg class="mark" role="img" aria-label="Atticus" [^>]*viewBox="0 0 580 147"[\s\S]*<\/svg><\/div>\s*<\/div><\/body>/);
    assert.ok(!cardHtml.includes("<b>Atticus</b>") && !cardHtml.includes("<img"));
    holdsBack(cardHtml, `${name} card`);
  }
  assert.match(novigFirst(loadNovigRecord()).span, /^Aug 3, 2026 to [A-Z][a-z]{2} \d{1,2}, 2026$/);
  assert.match(dkexFirst(loadDkexRecord()).span, /^Jun 11, 2026 to [A-Z][a-z]{2} \d{1,2}, 2026$/);
  assert.match(rotheraFirst(loadRotheraRecord()).span, /^Jul 28, 2026 to [A-Z][a-z]{2} \d{1,2}, 2026$/);
  // Rothera's files do not say which way a trade went, nor when a game starts: the first look says both, and how far the reading is off
  const rothera = words(renderFirstLookHtml({ audience: { name: "Robinhood", short: "Robinhood", base: "/first/robinhood" }, key: "k", ...rotheraFirst(loadRotheraRecord()) }));
  assert.ok(rothera.includes("From Rothera's public daily files · Prepared for Robinhood by Atticus") && rothera.includes("Each game's start is from ESPN's public schedule.") && rothera.includes("College football games and every other market are not covered."));
  assert.match(rothera, /It is read from the price\. Checked on 31 games of a public tape that does say: read this way, the tickets counted came out 11% under the true count, and the share of losing tickets that had been ahead 2 points under\./);
  assert.ok(!/DraftKings|DKeX|Novig|Crypto\.com|Prospect|Kalshi/.test(rothera));
  // with no record: said, and nothing else
  assert.match(kalshiFirst(loadKalshiRecord()).span, /^Sep 1\d, 2026 to [A-Z][a-z]{2} \d{1,2}, 2026$/);
  for (const source of [novigFirst(null), dkexFirst(null), rotheraFirst(null), kalshiFirst(null), underdogFirst(null), cryptocomFirst(null, "2¢ a contract")]) {
    const input = { audience: { name: "", short: "", base: "/first/x" }, key: "k", ...source };
    assert.equal(firstCardOf(input), null);
    assert.ok(renderFirstLookHtml(input).includes("The record of these games is not on this service yet.") && renderFirstCardHtml(null).includes("The record of these games is not on this service yet."));
    holdsBack(renderFirstLookHtml(input), "no record");
  }
});

test("the first looks on the service: each under its own key and no other, the page and the card and nothing behind them, and the full pages' keys do not open them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sv-first-"));
  const seedDir = join(dir, "seed");
  mkdirSync(seedDir);
  writeFileSync(join(seedDir, `${EVENT}.tape.jsonl`), `${GAME_LINES.join("\n")}\n`);
  const collector = new SportsCollector({ dataDir: join(dir, "data"), log: () => {}, readGames: async () => [], tape: { seedDir }, audienceKeys: KEYS, hostKeys: ["host-key"] });
  await collector.load();
  const get = (path: string): Out | null => {
    const out: Out = { status: 0, body: "", headers: {} };
    const res = { writeHead: (status: number, headers: Record<string, string>) => ((out.status = status), (out.headers = headers), res), end: (body: string) => (out.body = body) } as unknown as ServerResponse;
    return collector.audience({} as IncomingMessage, res, new URL(path, "http://localhost")) ? out : null;
  };

  // where they are, and the key of each: its own, long enough, and no other key of the service
  assert.deepEqual(AUDIENCES.filter((a) => a.kind === "first").map((a) => [a.id, a.base, a.keyEnv]), FIRST.map((f) => [f.id, f.base, f.keyEnv]));
  // a first look is never under a full page's address, where the full page's key would be the one asked for
  for (const f of FIRST) assert.ok(!AUDIENCES.some((a) => a.kind !== "first" && (f.base === a.base || f.base.startsWith(`${a.base}/`))), f.base);
  const every = Object.fromEntries(AUDIENCES.map((a) => [a.keyEnv, KEYS[a.id as keyof typeof KEYS]]));
  const states = (env: Record<string, string>) => sportsCollectorFromEnv({ SPORTS_VENUES_DATA_DIR: join(dir, "env"), ...env }).health().audiencePages as string[];
  assert.deepEqual(states(every), AUDIENCES.map(() => "on"));
  for (const f of FIRST) {
    const at = AUDIENCES.findIndex((a) => a.id === f.id);
    assert.equal(states({})[at], "off: its key is not set", f.id);
    assert.equal(states({ [f.keyEnv]: "short" })[at], "off: its key is shorter than 16 characters", f.id);
    for (const other of AUDIENCES.filter((a) => a.id !== f.id)) assert.equal(states({ ...every, [f.keyEnv]: every[other.keyEnv] })[at], "off: its key is the same as another key of this service", `${f.id} with the key of ${other.id}`);
    for (const host of ["BTC_CURVE_TOKEN", "SPORTS_VENUES_TOKEN"]) assert.equal(states({ ...every, [host]: every[f.keyEnv] })[at], "off: its key is the same as another key of this service", `${f.id} ${host}`);
  }

  for (const f of FIRST) {
    const key = KEYS[f.id];
    for (const sub of ["", "/card"]) {
      const out = get(`${f.base}${sub}?k=${key}`)!;
      assert.equal(out.status, 200, `${f.base}${sub}`);
      assert.deepEqual([out.headers["content-type"], out.headers["referrer-policy"], out.headers["cache-control"], out.headers["x-robots-tag"]], ["text/html; charset=utf-8", "no-referrer", "no-store", "noindex, nofollow"]);
      assert.ok(out.body.includes(`Lock in on ${f.exchange.replace("'", "&#39;")}`) && out.body.includes('<meta name="robots" content="noindex,nofollow">'), `${f.base}${sub}`);
      // the key is in the address and nowhere on the page
      assert.ok(!out.body.includes(key), `${f.base}${sub}`);
      holdsBack(out.body, `${f.base}${sub}`);
    }
    // no key, a wrong key, every other key of the service, and anything behind the two addresses
    const others = Object.entries(KEYS).filter(([id]) => id !== f.id).map(([, k]) => k);
    for (const path of [f.base, `${f.base}/card`, `${f.base}?k=host-key`, `${f.base}?k=${key}x`, ...others.flatMap((k) => [`${f.base}?k=${k}`, `${f.base}/card?k=${k}`]), `${f.base}/api?k=${key}`, `${f.base}/lock?k=${key}`, `${f.base}/card/more?k=${key}`])
      assert.deepEqual([get(path)?.status, get(path)?.body], [404, "not found"], path);
    // and its key opens no other page: not the full one, not the internal ones, not another first look
    for (const a of AUDIENCES.filter((x) => x.id !== f.id)) for (const sub of ["", "/card", "/api", "/lock"]) assert.deepEqual([get(`${a.base}${sub}?k=${key}`)?.status, get(`${a.base}${sub}?k=${key}`)?.body], [404, "not found"], `${a.base}${sub} with the key of ${f.id}`);
  }
  // nothing sits at /first itself
  assert.equal(get(`/first?k=${KEYS["novig-first"]}`), null);
  // the full pages are still there under their own keys, and they do name what a first look does not
  for (const [path, key] of [["/novig", KEYS.novig], ["/draftkings", KEYS.draftkings], ["/prospect", KEYS.prospect], ["/robinhood", KEYS.robinhood], ["/underdog", KEYS.underdog]] as const) {
    const full = get(`${path}?k=${key}`)!;
    assert.equal(full.status, 200, path);
    assert.match(words(full.body), /stake back/i, path);
  }

  // Crypto.com's exchange: the tape kept on the service, made for no one reader
  const report = sumReplays([replayGame(parseCapsule(GAME_LINES)!, FEE)]);
  const f = firstFigures(report.all);
  const retail = openTallyOf(report.all, "all", "small");
  // two tickets: the away one was ahead and lost, and used Lock in first
  assert.deepEqual([retail.n, f.zero, retail.lostAheadEver, f.zeroWith, f.used, f.lostUsed, f.wonUsed], [2, 1, 1, 0, 2, 1, 1]);
  const cdc = words(get(`/first/cryptocom?k=${KEYS["cryptocom-first"]}`)!.body);
  assert.ok(cdc.includes("From the public trade tape of Crypto.com's US exchange · Prepared by Atticus") && !cdc.includes("Prepared for"));
  assert.ok(cdc.includes("Across 1 games on Crypto.com's exchange, 50% of retail tickets on a team to win finished at $0, and 100% of those were ahead at some point in the game. With Lock in on the same tickets, 0% finish at $0."));
  assert.ok(cdc.includes(`With Lock in they keep ${usd(f.kept)}.`) && cdc.includes("Nov 11, 2026 to Nov 11, 2026") && cdc.includes("The exchange's fee is counted as 2¢ a contract."));
  // it names no platform, and says whose order it is without saying whose customers
  assert.ok(cdc.includes("For the platform the customer trades on, it is one more order, sent to the exchange like any other. Nobody takes the other side: not the platform, not Atticus.") && !/Prospect|Novig|DraftKings|DKeX/.test(cdc));
  const cdcCard = words(get(`/first/cryptocom/card?k=${KEYS["cryptocom-first"]}`)!.body);
  assert.ok(cdcCard.includes("Lock in on Crypto.com's exchange 1 games · 2 retail tickets on a team to win · Nov 11, 2026 to Nov 11, 2026") && cdcCard.includes("50% of retail tickets finished at $0 100% of those were ahead at some point in the game 0% finish at $0 with Lock in on the same tickets"));
  // the first looks of the five exchanges with a record are of the records shipped with the code
  assert.ok(words(get(`/first/novig?k=${KEYS["novig-first"]}`)!.body).includes(`Across ${num(loadNovigRecord()!.report.all.games)} games on Novig`));
  assert.ok(words(get(`/first/draftkings?k=${KEYS["draftkings-first"]}`)!.body).includes(`Across ${num(loadDkexRecord()!.report.all.games)} games on DKeX`));
  assert.ok(words(get(`/first/robinhood?k=${KEYS["robinhood-first"]}`)!.body).includes(`Across ${num(loadRotheraRecord()!.report.all.games)} games on Rothera`));
  assert.ok(words(get(`/first/kalshi?k=${KEYS["kalshi-first"]}`)!.body).includes(`Across ${num(loadKalshiRecord()!.report.all.games)} games on Kalshi`));
  assert.ok(words(get(`/first/underdog?k=${KEYS["underdog-first"]}`)!.body).includes(`Across ${num(loadUnderdogRecord()!.report.all.games)} games on UDX`));
});
