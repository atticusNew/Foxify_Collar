/**
 * The operator's view of the index contracts (src/btcCurve/macro/desk.ts and deskHtml.ts):
 * what Now is made of, the list of prices taken as it is sorted, filtered, paged and
 * downloaded, how a line of takings reads, the three screens, and that none of it is served
 * to a reader shown results.
 */

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import { MacroCollector } from "../src/btcCurve/macro/collector";
import { etToUtcMs } from "../src/btcCurve/macro/contracts";
import { DESK_KINDS, DESK_MARKETS, TAKEN_DEFAULT, deskNow, deskRules, readsAs, takenAsk, takenCsv, takenPage, takenQuery, type DeskStream } from "../src/btcCurve/macro/desk";
import { renderDeskNow, renderDeskRecord, renderDeskRules, renderTaken } from "../src/btcCurve/macro/deskHtml";
import { MinuteIndex, type MinuteBars } from "../src/btcCurve/macro/minutes";
import { clockUnits } from "../src/btcCurve/macro/model";
import { REPLAY_NOTES, REPLAY_PAPER, TICKS_OFF_WORDS, TRADES_LISTED, replayTape, type IndexReplay, type TakeLine, type TapeEvent } from "../src/btcCurve/macro/replay";
import type { MacroReport } from "../src/btcCurve/macro/report";
import { KillBook } from "../src/btcCurve/macro/rules";

const MIN = 60_000;
const RATE = 5e-7;
const et = (d: number, hh: number, mm = 0): number => etToUtcMs(2026, 12, d, hh, mm);
const text = (html: string): string => html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/\s+/g, " ");
const FRAME = { base: "/indexes", token: "s3cret key", links: [{ label: "BTC curve", href: "/?k=s3cret%20key" }, { label: "Operator view", href: "/indexes/desk?k=s3cret%20key" }] };
const OFF: DeskStream = { on: false, why: "no Kalshi key is set", connected: false, connectedSince: null, aheadMin: 75, watching: 0, holes: 0, linesWritten: 0, writtenTodayMb: 0 };
const NONE = { stream: OFF, ticks: { files: 0, newestDay: null }, record: "none" as const };

/** Sessions of one-minute bars, each minute one standard move of its share of the clock, up then down. */
function sessions(days: number[], symbol = "^GSPC", start = 7000): MinuteBars {
  const bars: MinuteBars = { symbol, t: [], c: [] };
  for (const d of days) {
    let px = start;
    const open = et(d, 9, 30);
    for (let i = 0; i < 390; i += 1) {
      const at = open + i * MIN;
      if (i > 0) px *= Math.exp((i % 2 ? 1 : -1) * Math.sqrt(RATE * clockUnits(at, at + MIN, "sp500")));
      bars.t.push(at);
      bars.c.push(px);
    }
  }
  return bars;
}
const DAYS = [1, 2, 3, 4, 7, 8];
const BARS = sessions(DAYS);
const INDEX = new MinuteIndex(BARS, "sp500");
const INPUTS = { bars: new Map([["sp500" as const, INDEX]]), feeOf: () => 0.07 };

/** A ladder of one contract a hair under the index's last minute, with trades at the prices and sizes given, each a second after the last: the taker buying at an offer ("yes") or selling at a bid ("no"). */
function ladder(event: string, settleMs: number, tenor: "hourly" | "fifteen", prices: Array<[number, number, "yes" | "no"]>): TapeEvent {
  const last = (INDEX.last(settleMs) as { price: number }).price;
  const level = Math.round(last * 0.99995 * 100) / 100;
  return { event, market: "sp500", tenor, settleMs, value: last, rows: [{ ticker: `${event}-T${level}`, kind: "above", lower: level, upper: null, result: 1, volume: 500, trades: prices.map(([price, size, side], i) => [settleMs - 30 * MIN + 20_000 + i * 1000, price, size, side]) }] };
}

/** Three ladders over two days: four offers bought under the band, two bids sold over it. */
async function replay(listed?: number): Promise<IndexReplay> {
  const tape = await replayTape(
    [
      ladder("KXINXU-26DEC07H1100", et(7, 11), "hourly", [[20, 10, "yes"], [22, 300, "yes"]]),
      ladder("KXINX15M-26DEC071215", et(7, 12, 15), "fifteen", [[95, 40, "no"]]),
      ladder("KXINXU-26DEC08H1100", et(8, 11), "hourly", [[24, 5, "yes"], [26, 7, "yes"], [96, 60, "no"]]),
    ],
    INPUTS,
    undefined,
    listed,
  );
  return { builtAt: new Date(et(8, 18)).toISOString(), tookMs: 5, days: ["2026-12-07", "2026-12-08"], paper: REPLAY_PAPER, tape, stream: null, streamOff: "No stream is recorded: no Kalshi key is set.", streamOnTrades: null, ticks: [], ticksOff: TICKS_OFF_WORDS, notes: [...REPLAY_NOTES] };
}

/** A reading with what Now reads off it, and nothing else. */
function reading(nowMs: number, ageSec = 20): MacroReport {
  const row = (event: string, level: number, over: Record<string, unknown> = {}) => ({ ticker: `${event}-T${level}`, kind: "above", lower: level, upper: null, label: `${level} or above`, bidCents: 40, askCents: 43, bidQty: 120, askQty: 80, fair: { p: 0.5, lo: 0.46, hi: 0.54, beyond: false }, buy: null, sell: null, clean: null, room: null, ...over });
  const cheap = { side: "buy", priceCents: 43, qty: 80, pastBandCents: 1.6, confirmed: true };
  const made = (asset: string, event: string, tenor: string, leftMs: number, rows: unknown[], over: Record<string, unknown> = {}) => ({ asset, series: event.split("-")[0], tenor, event, settlesAt: new Date(nowMs + leftMs).toISOString(), secondsLeft: leftMs / 1000, read: { price: 7251.25, atMs: nowMs - (ageSec + 4) * 1000, name: "S&P 500 index" }, forward: 7250, swingKind: "minutes", noFair: null, notGraded: null, notGradedFor: null, score: 61, spreadCents: 3, rows, ...over });
  const hourly = "KXINXU-26DEC09H1100";
  const quarter = "KXINX15M-26DEC091030";
  return {
    at: new Date(nowMs - ageSec * 1000).toISOString(),
    intervalSec: 60,
    assets: [
      {
        id: "sp500",
        name: "S&P 500",
        reference: { read: { price: 7251.25, atMs: nowMs - (ageSec + 4) * 1000, name: "S&P 500 index" }, what: "the S&P 500 index" },
        ladders: [
          made("sp500", hourly, "hourly", 40 * MIN, [7230, 7235, 7240, 7245, 7250, 7255, 7260, 7265, 7270, 7275, 7280].map((k) => row(hourly, k, k === 7250 ? { buy: cheap } : k === 7280 ? { bidCents: 0, bidQty: 0, askCents: 100, askQty: 0, fair: null } : {}))),
          made("sp500", quarter, "fifteen", 10 * MIN, [row(quarter, 7250)]),
          made("sp500", "KXINX-26DEC09H1600", "daily", 30 * MIN, [row("KXINX-26DEC09H1600", 7250, { buy: cheap })]),
          made("sp500", "KXINXU-26DEC09H1400", "hourly", 220 * MIN, [row("KXINXU-26DEC09H1400", 7250)]),
        ],
      },
      { id: "nasdaq100", name: "Nasdaq 100", reference: null, ladders: [made("nasdaq100", "KXNASDAQ100U-26DEC09H1100", "hourly", 40 * MIN, [row("KXNASDAQ100U-26DEC09H1100", 26000, { fair: null })], { read: null, forward: null, swingKind: null, noFair: "No index price was read." })] },
      { id: "gold", name: "Gold", reference: null, ladders: [made("gold", "KXGOLDH-26DEC09H1100", "hourly", 40 * MIN, [row("KXGOLDH-26DEC09H1100", 4200, { buy: cheap })])] },
    ],
    standouts: [
      { ticker: `${hourly}-T7250`, event: hourly, label: "7250 or above", settlesAt: new Date(nowMs + 40 * MIN).toISOString(), side: "buy", priceCents: 43, qty: 80, fairCents: 50, bandLoCents: 46, bandHiCents: 54, feeCents: 1.4, pastBandCents: 1.6, confirmed: true },
      { ticker: "KXGOLDH-26DEC09H1100-T4200", event: "KXGOLDH-26DEC09H1100", label: "4200 or above", settlesAt: new Date(nowMs + 40 * MIN).toISOString(), side: "buy", priceCents: 43, qty: 80, fairCents: 50, bandLoCents: 46, bandHiCents: 54, feeCents: 1.4, pastBandCents: 1.6, confirmed: true },
    ],
  } as unknown as MacroReport;
}

test("desk: what is on the view", () => {
  assert.deepEqual([[...DESK_MARKETS], [...DESK_KINDS].sort()], [["sp500", "nasdaq100"], ["fifteen", "hourly"]]);
});

test("desk now: the ladders in their final hour, soonest first, the contracts near the money, and the prices outside the band", () => {
  const now = et(9, 10, 20);
  const n = deskNow(reading(now), now, { stream: { ...OFF, on: true, connected: true, watching: 22 }, ticks: { files: 2, newestDay: "2026-12-08" }, record: "ready" });
  assert.deepEqual(n.session, { open: true, closesAt: new Date(et(9, 16)).toISOString(), opensAt: null });
  assert.deepEqual(n.reading, { at: new Date(now - 20_000).toISOString(), ageSec: 20, everySec: 60, current: true });
  // the daily ladder, the hourly one hours out and gold are not on the view
  assert.deepEqual(n.inPlay.map((l) => [l.event, l.kind, l.secondsLeft, l.graded, l.outside]), [
    ["KXINX15M-26DEC091030", "S&P 500, 15 minute", 600, true, 0],
    ["KXINXU-26DEC09H1100", "S&P 500, hourly", 2400, true, 1],
    ["KXNASDAQ100U-26DEC09H1100", "Nasdaq 100, hourly", 2400, false, 0],
  ]);
  const hourly = n.inPlay[1];
  assert.deepEqual([hourly.price, hourly.priceAgeSec, hourly.swing, hourly.why], [7251.25, 4, "minutes", null]);
  assert.deepEqual(hourly.rows.map((r) => r.label), [7230, 7235, 7240, 7245, 7250, 7255, 7260, 7265, 7270].map((k) => `${k} or above`), "four either side of the money");
  assert.deepEqual(hourly.rows[4], { ticker: "KXINXU-26DEC09H1100-T7250", label: "7250 or above", bidCents: 40, bidQty: 120, askCents: 43, askQty: 80, fairCents: 50, lowCents: 46, highCents: 54, outside: { side: "buy", priceCents: 43, qty: 80, pastBandCents: 1.6, confirmed: true } });
  assert.deepEqual([n.inPlay[2].why, n.inPlay[2].price, n.inPlay[2].rows[0].fairCents], ["No index price was read.", null, null]);
  assert.deepEqual(n.outside.map((o) => [o.ticker, o.kind, o.side, o.priceCents, o.pastBandCents, o.secondsLeft]), [["KXINXU-26DEC09H1100-T7250", "S&P 500, hourly", "buy", 43, 1.6, 2400]]);
  assert.deepEqual(n.prices, [
    { marketId: "sp500", market: "S&P 500", price: 7251.25, ageSec: 24, what: "the S&P 500 index" },
    { marketId: "nasdaq100", market: "Nasdaq 100", price: null, ageSec: null, what: null },
  ]);
  assert.equal(n.next, null, "said only when nothing is in its final hour");

  // a book with no bid and no offer is shown as none, not as 0 and 100 cents
  const edge = deskNow(reading(now), now + 35 * MIN, NONE).inPlay.find((l) => l.event === "KXINXU-26DEC09H1100");
  assert.equal(edge?.secondsLeft, 300);
  const wide = deskNow({ ...reading(now), assets: reading(now).assets.map((a) => ({ ...a, ladders: a.ladders.map((l) => ({ ...l, forward: 7280 })) })) } as MacroReport, now, NONE).inPlay[1].rows.at(-1);
  assert.deepEqual([wide?.bidCents, wide?.askCents, wide?.fairCents], [null, null, null]);

  // a reading that has stopped being renewed is said to be stopped
  assert.equal(deskNow(reading(now), now + 10 * MIN, NONE).reading?.current, false);
});

test("desk now: with the session shut, and before the first reading", () => {
  const night = et(8, 22);
  const shut = deskNow(reading(night), night, NONE);
  assert.deepEqual(shut.session, { open: false, closesAt: null, opensAt: new Date(et(9, 9, 30)).toISOString() });
  const none = deskNow(null, night, NONE);
  assert.deepEqual([none.reading, none.inPlay, none.outside, none.next, none.prices.map((p) => p.price)], [null, [], [], null, [null, null]]);
  // nothing within the hour: the next ladder of these kinds is named
  const later = reading(night);
  for (const a of later.assets) a.ladders = a.ladders.filter((l) => l.event === "KXINXU-26DEC09H1400");
  assert.deepEqual(deskNow(later, night, NONE).next, { kind: "S&P 500, hourly", settlesAt: new Date(night + 220 * MIN).toISOString() });

  const html = renderDeskNow(none, FRAME);
  assert.match(text(html), /New York session Shut opens Wed, Dec 9, 9:30 AM\. Holidays are not known to this clock/);
  assert.match(text(html), /Reading Warming up .*Kalshi book stream Off no Kalshi key is set .*Futures ticks None held/);
  assert.match(text(renderDeskNow(deskNow(later, night, NONE), FRAME)), /The New York session is shut, so no contract is in its final hour\. It opens Wed, Dec 9, 9:30 AM New York\. Next to settle: S&P 500, hourly, Wed, Dec 9, 1:40 AM New York\. What these contracts did on the days already settled is on Record \./);
});

test("desk: how a line of takings reads", () => {
  const line = (centsEach: number, se: number, hedged: [number, number] | null, ladders = 100): TakeLine => ({ taken: 500, ladders, won: 0.5, centsEach, centsSe: se, days: 10, centsSeByDay: se / 2, dollarsAtClip: 0, dollarsSe: 0, hedged: hedged ? { centsEach: hedged[0], centsSe: hedged[1], centsSeByDay: null, dollarsAtClip: 0, dollarsSe: 0 } : null });
  assert.equal(readsAs(line(5, 2, [4, 1.5])), "gain");
  assert.equal(readsAs(line(-5, 2, [-4, 1.5])), "loss");
  assert.equal(readsAs(line(5, 2, [2, 1.5])), "unclear", "the figure with the offset does not clear nothing");
  assert.equal(readsAs(line(5, 2, [-4, 1.5])), "unclear", "the two disagree");
  assert.equal(readsAs(line(3, 2, [4, 1.5])), "unclear");
  assert.equal(readsAs(line(5, 2, null)), "gain", "with no offset figure the one there is judged alone");
  assert.equal(readsAs(line(5, 2, [4, 1.5], 29)), "few");
  // the error over days is the one judged on when it is the wider
  assert.equal(readsAs({ ...line(5, 2, null), centsSeByDay: 3 }), "unclear");
});

test("desk: the list of prices taken: asked for, sorted, filtered, paged and downloaded", async () => {
  const r = await replay(100);
  assert.equal(r.tape.listIsAll, true);
  const ask = (q: string) => takenAsk(new URLSearchParams(q));
  assert.deepEqual(ask(""), TAKEN_DEFAULT);
  assert.deepEqual(ask("source=&day=&kind=&side=&sort=&dir="), TAKEN_DEFAULT, "a form's blanks are the defaults");
  for (const [q, why] of [["source=fills", "source: tape or stream"], ["side=long", "side: buy or sell"], ["day=8 Dec", "day: YYYY-MM-DD"], ["sort=profit", "sort: one of at, cents, hedgedCents, contracts, secondsLeft, priceCents, seconds"], ["dir=up", "dir: asc or desc"], ["offset=-1", "offset: a whole number up to 10000000"], ["limit=501", "limit: a whole number up to 500"]]) assert.equal(ask(q), why, q);
  const full = ask("source=stream&kind=S%26P+500%2C+hourly&side=sell&day=2026-12-08&sort=cents&dir=asc&offset=50&limit=25");
  assert.ok(typeof full !== "string");
  assert.deepEqual(takenAsk(new URLSearchParams(takenQuery(full))), full, "an asking written out reads back the same");
  assert.equal(takenQuery(TAKEN_DEFAULT), "");
  assert.equal(takenQuery(TAKEN_DEFAULT, { sort: "cents", offset: 50 }), "sort=cents&offset=50");

  const all = takenPage(r, TAKEN_DEFAULT);
  assert.deepEqual([all.taken, all.held, all.heldIsAll, all.matched, all.hasStream], [6, 6, true, 6, false]);
  assert.deepEqual(all.rows.map((x) => [x.at.slice(0, 10), x.side, x.priceCents, x.contracts]), [["2026-12-08", "sell", 96, 60], ["2026-12-08", "buy", 26, 7], ["2026-12-08", "buy", 24, 5], ["2026-12-07", "sell", 95, 40], ["2026-12-07", "buy", 22, 300], ["2026-12-07", "buy", 20, 10]], "newest first");
  assert.deepEqual([all.kinds, all.days], [["S&P 500, 15 minute", "S&P 500, hourly"], ["2026-12-08", "2026-12-07"]]);
  // the plain mean of every row is the figure the record gives for all of them
  assert.equal(all.meanCents, r.tape.taken.all?.centsEach);
  assert.equal(all.meanHedgedCents, r.tape.taken.all?.hedged?.centsEach);
  assert.ok(all.rows.every((x) => x.seconds === null && x.openedBy === null && x.traded === null), "the stream's own columns are blank on a row off the tape");

  const by = (q: string) => takenPage(r, ask(q) as typeof TAKEN_DEFAULT);
  assert.deepEqual(by("sort=contracts").rows.map((x) => x.contracts), [300, 60, 40, 10, 7, 5]);
  assert.deepEqual(by("sort=priceCents&dir=asc").rows.map((x) => x.priceCents), [20, 22, 24, 26, 95, 96]);
  const worst = by("sort=cents&dir=asc").rows.map((x) => x.cents);
  assert.deepEqual(worst, [...worst].sort((a, b) => a - b));
  assert.deepEqual(by("side=sell").rows.map((x) => x.priceCents), [96, 95]);
  assert.deepEqual(by("day=2026-12-07&side=buy").rows.map((x) => x.priceCents), [22, 20]);
  assert.deepEqual([by("kind=S%26P+500%2C+15+minute").matched, by("kind=S%26P+500%2C+15+minute").rows[0].ticker.split("-")[0]], [1, "KXINX15M"]);
  assert.deepEqual([by("kind=Gold").matched, by("kind=Gold").meanCents, by("kind=Gold").rows], [0, null, []]);
  const second = by("sort=contracts&offset=2&limit=3");
  assert.deepEqual([second.matched, second.rows.map((x) => x.contracts)], [6, [40, 10, 7]]);
  assert.deepEqual([by("source=stream").matched, by("source=stream").taken], [0, 0], "no stream was recorded");

  // the file carries every row the filters leave, not a page of them
  const csv = takenCsv(r, ask("sort=contracts&limit=2") as typeof TAKEN_DEFAULT).trimEnd().split("\n");
  assert.equal(csv[0], "time_utc,time_new_york,contract,kind,side,price_cents,fair_cents,band_low_cents,band_high_cents,fee_cents,contracts,minutes_left,index_price_age_sec,settled_yes,cents_after_fee,cents_with_offset");
  assert.equal(csv.length, 7);
  const first = all.rows.find((x) => x.contracts === 300) as (typeof all.rows)[number];
  assert.equal(csv[1], [first.at, "2026-12-07 10:30:21", first.ticker, '"S&P 500, hourly"', "bought", 22, first.fairCents, first.lowCents, first.highCents, first.feeCents, 300, 29.7, first.priceAgeSec, "yes", first.cents, first.hedgedCents].join(","));
  assert.deepEqual(takenCsv(r, ask("side=sell&source=stream") as typeof TAKEN_DEFAULT).trimEnd().split("\n"), [`${csv[0]},opened_by,outside_band_sec,record_ended_first,traded_there`]);

  // a list that was cut says so
  const cut = takenPage(await replay(2), TAKEN_DEFAULT);
  assert.deepEqual([cut.taken, cut.held, cut.heldIsAll], [6, 2, false]);
  assert.match(text(renderTaken(cut, FRAME)), /The list holds the newest 2 of 6 taken\./);
});

test("desk: the three screens: one frame, the key on every link, each figure said for what it is, and no dashes", async () => {
  const now = et(9, 10, 20);
  const r = await replay(100);
  const nowHtml = renderDeskNow(deskNow(reading(now), now, { stream: { ...OFF, on: true, connected: true, watching: 22, holes: 1, writtenTodayMb: 3.4 }, ticks: { files: 2, newestDay: "2026-12-08" }, record: "ready" }), FRAME);
  const record = renderDeskRecord({ state: "ready", replay: r, ageSec: 240, refreshing: false }, TAKEN_DEFAULT, FRAME);
  const rules = renderDeskRules(deskRules(new KillBook(JSON.stringify({ "sp500.hourly": { jump: "10 cents", within: "250 us", levels: "2 of 3", pulls: "both" } })), r, { readingEverySec: 60, minPastBandCents: 0.5, replayDays: 15, stream: { on: false, why: "no Kalshi key is set", aheadMin: 75, rowsEachSide: 6, priceEverySec: 10, retainDays: 30, maxMbADay: 100 }, sheet: "S&P 500 and Nasdaq 100" }), FRAME);
  for (const [name, html] of [["now", nowHtml], ["record", record], ["rules", rules]] as const) {
    assert.ok(!/[\u2013\u2014]|&mdash;|&ndash;/.test(html), `${name}: no em or en dash`);
    assert.ok(!/guarantee|risk[- ]free|riskless|arbitrage/i.test(text(html)), name);
    for (const tab of ["/indexes/desk?k=s3cret%20key", "/indexes/desk/record?k=s3cret%20key", "/indexes/desk/rules?k=s3cret%20key"]) assert.ok(html.includes(`href="${tab}"`), `${name}: ${tab}`);
    assert.match(html, new RegExp(`aria-current="page">${name === "now" ? "Now" : name === "record" ? "Record" : "Rules"}<`));
    assert.match(text(html), /BTC curve · Operator view/);
  }

  const n = text(nowHtml);
  assert.match(n, /New York session Open closes 4:00 PM .*Reading 20 s ago .*Kalshi book stream Recording 22 contracts watched, 1 hole, 3\.4 MB today .*S&P 500 price 7,251\.25 24 s old\. Read from the S&P 500 index .*Nasdaq 100 price Not read .*Futures ticks 2 day files newest 2026-12-08/);
  assert.match(n, /3 ladders in their final hour , 2 of them with fair prices, 11 contracts near the money, 1 Kalshi price outside the band after the fee \./);
  assert.match(n, /7250 or above S&P 500, hourly 11:00 AM, 40 min left Buy at the offer 43¢ 80 50¢ 46\.0 to 54\.0 1\.6¢ yes/);
  assert.match(n, /A price flagged here is a lead to look at, not a result\./);
  assert.match(n, /S&P 500, 15 minute settles 10:30 AM, 10 min left inside the band .*S&P 500, hourly settles 11:00 AM, 40 min left 1 price outside the band .*Nasdaq 100, hourly settles 11:00 AM, 40 min left no fair price no price read/);
  assert.match(nowHtml, /<div id="now" data-frag="\/indexes\/desk\/now\?k=s3cret%20key">/);
  assert.match(nowHtml, /<details class="fold" data-k="KXINXU-26DEC09H1100">/);

  const rec = text(record);
  const all = r.tape.taken.all as TakeLine;
  assert.match(rec, /Paper : no order was placed 2026-12-07 to 2026-12-08 , 2 New York weekdays, 2 with prices taken 3 ladders, 6 trades read Price under the fair price: minute bar, a stand-in Book stream: none recorded Read 4 min ago/);
  assert.match(rec, /6 prices taken on 3 ladders made .*Under 30 ladders that is a count, not a result\./);
  assert.match(rec, /Stand-in price: read this as a check of the method, not as what a fast engine makes\. No futures tick file is held\./);
  assert.match(rec, new RegExp(`All 6 3 needs the stream .* too few ladders S&P 500, 15 minute 1 1 needs the stream .* too few ladders S&P 500, hourly 5 3 needs the stream`));
  assert.ok(rec.includes(`$${Math.abs(all.dollarsAtClip).toLocaleString("en-US")}`));
  for (const want of ["By day 2 days:", "By time left to settle", "Bought and sold bought", "Is the fair price more accurate than Kalshi's", "What an older price costs", "The price under the fair price waiting on the futures tick file", "Kalshi's order book by stream not recorded on these days", "Orders left resting needs the stream", "Quoting both sides as one book needs the stream", "Orders of our own can only be replayed against Kalshi's book stream", "The trade trigger waiting on a tick file with the future's quotes and trades", "Every price taken", "Download 6 rows (CSV)", "1 to 6 of 6", "What these figures are not"]) assert.ok(rec.includes(want), want);
  assert.match(record, /href="\/indexes\/api\/desk\/trades\.csv\?k=s3cret%20key" download/);
  assert.match(record, /<a href="\/indexes\/desk\/record\?k=s3cret%20key&amp;sort=cents#taken" data-q="sort=cents"/);
  assert.match(record, /<input type="hidden" name="k" value="s3cret key">/);
  // a column already sorted on turns the other way, and a filter is carried through the sort and into the file
  const sorted = renderTaken(takenPage(r, { ...TAKEN_DEFAULT, sort: "cents", side: "sell" }), FRAME);
  assert.match(sorted, /aria-sort="descending"><a href="[^"]*" data-q="side=sell&amp;sort=cents&amp;dir=asc"/);
  assert.match(sorted, /trades\.csv\?k=s3cret%20key&amp;side=sell&amp;sort=cents" download>Download 2 rows/);
  assert.match(text(sorted), /2 of 6 trades on the tape match\. .*A slice picked after the fact is a count, not a result\./);
  assert.match(text(renderTaken(takenPage(r, { ...TAKEN_DEFAULT, kind: "Gold" }), FRAME)), /0 of 6 trades on the tape match\. No row matches\./);

  assert.match(text(renderDeskRecord({ state: "reading", since: "", progress: "Day 3 of 15." }, TAKEN_DEFAULT, FRAME)), /The record is being read\. .*Day 3 of 15\./);
  assert.match(renderDeskRecord({ state: "reading", since: "", progress: "" }, TAKEN_DEFAULT, FRAME), /http-equiv="refresh" content="15"/);
  assert.match(text(renderDeskRecord({ state: "failed", error: "Kalshi answered 503" }, TAKEN_DEFAULT, FRAME)), /The record could not be built\. Kalshi answered 503\./);

  const ru = text(rules);
  assert.match(ru, /S&P 500, 15 minute KXINX15M .*S&P 500, hourly KXINXU .*Not a futures price\./);
  assert.ok(ru.indexOf("Nasdaq 100, hourly KXNASDAQ100U") > 0);
  assert.match(ru, /S&P 500, 15 minute 1 100% 100% 0\.00 points 0\.00 points S&P 500, hourly 2 100% 100% 0\.00 points 0\.00 points Measured on 2026-12-07 to 2026-12-08:/);
  assert.match(ru, /from 60 minutes to 1 minute before it settles\. Its fair price is between 5 and 95 cents\./);
  assert.match(ru, /under the low end of the band by more than 0\.5 cents\./);
  assert.match(ru, /A firm's futures tick no more than 60 seconds old.*no more than 180 seconds old\. This is the stand-in/);
  assert.match(ru, /Under 30 ladders a line is a count, not a result\./);
  assert.match(ru, /S&P 500, hourly Pull when the price moves 10 cents of the Kalshi price inside 250 microseconds\. .*What is pulled: the resting order and the offsetting future\. set/);
  assert.match(ru, /S&P 500, 15 minute None given yet\. blank/);
  // a part of a contract is shown as a part, not as none
  const part = renderTaken({ ...takenPage(r, TAKEN_DEFAULT), rows: takenPage(r, TAKEN_DEFAULT).rows.slice(0, 1).map((x) => ({ ...x, contracts: 0.22 })) }, FRAME);
  assert.match(part, /<td>0\.22<\/td>/);
  assert.match(ru, /Kalshi book stream off: no Kalshi key is set/);
  assert.match(text(renderDeskRules(deskRules(new KillBook(), null, { readingEverySec: 60, minPastBandCents: 0.5, replayDays: 15, stream: { on: true, why: null, aheadMin: 75, rowsEachSide: 6, priceEverySec: 10, retainDays: 30, maxMbADay: 100 }, sheet: "" }), FRAME)), /Measured when the record is read\. Open Record once, then come back\. .*Kalshi book stream on: 6 contracts either side of the money on each ladder, from 75 minutes before it settles/);
});

/** Kalshi's public listing and the price source, as far as the record asks of them: one ladder, with `trades` cheap offers taken on it. */
function recordFetch(trades: number): typeof fetch {
  const settle = et(8, 11);
  const event = "KXINXU-26DEC08H1100";
  const last = (INDEX.last(settle) as { price: number }).price;
  const level = Math.round(last * 0.99995 * 100) / 100;
  const t0 = settle - 29 * MIN + 20_000;
  return (async (input: string) => {
    const url = String(input);
    if (url.includes("/v8/finance/chart/")) {
      const symbol = decodeURIComponent(/chart\/([^?]+)/.exec(url)?.[1] ?? "");
      const from = Number(/period1=(\d+)/.exec(url)?.[1]) * 1000;
      const to = Number(/period2=(\d+)/.exec(url)?.[1]) * 1000;
      const bars = symbol === "^GSPC" ? BARS : sessions(DAYS, "^NDX", 26_000);
      const keep = bars.t.map((t, i) => [t, bars.c[i]]).filter(([t]) => t >= from && t <= to);
      return new Response(JSON.stringify({ chart: { result: [{ timestamp: keep.map(([t]) => t / 1000), indicators: { quote: [{ close: keep.map(([, c]) => c) }] } }] } }), { status: 200 });
    }
    const series = /\/series\/([^/?]+)/.exec(url);
    if (series) return new Response(JSON.stringify({ series: { ticker: series[1], fee_type: "quadratic", fee_multiplier: 1 } }), { status: 200 });
    const list = /\/markets\?event_ticker=([^&]+)/.exec(url);
    if (list && decodeURIComponent(list[1]) === event) return new Response(JSON.stringify({ markets: [{ ticker: `${event}-T${level}`, strike_type: "greater", floor_strike: level, result: "yes", expiration_value: String(last), close_time: new Date(settle).toISOString(), volume_fp: "5000.00" }], cursor: "" }), { status: 200 });
    if (list) return new Response(JSON.stringify({ markets: [], cursor: "" }), { status: 200 });
    if (url.includes("/markets/trades")) return new Response(JSON.stringify({ trades: Array.from({ length: trades }, (_, i) => ({ created_time: new Date(t0 + i * 1000).toISOString(), yes_price_dollars: "0.2000", count_fp: `${i + 1}.00`, taker_side: "yes" })), cursor: "" }), { status: 200 });
    throw new Error(`unexpected address ${url}`);
  }) as unknown as typeof fetch;
}

test("desk through the service: the three screens, the list and the file for the operator, none of it for a reader shown results, and Now starts no read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desk-service-"));
  const now = et(8, 18);
  const many = TRADES_LISTED + 50;
  const c = new MacroCollector({ dataDir: dir, replayDays: 1, fetchImpl: recordFetch(many), prices: { base: "https://prices.test" }, clock: () => now, log: () => undefined, replay: { pauseMs: 0 } });
  const call = (path: string, operator: boolean): Promise<{ handled: boolean; status: number; type: string; disposition: string; body: string }> =>
    new Promise((resolve) => {
      const got = { status: 0, type: "", disposition: "", chunks: [] as Buffer[] };
      const res = Object.assign(new Writable({ write: (chunk, _e, cb) => (got.chunks.push(Buffer.from(chunk)), cb()) }), { writeHead: (s: number, h: Record<string, string>) => ((got.status = s), (got.type = h["content-type"]), (got.disposition = h["content-disposition"] ?? "")) });
      const req = Object.assign(Readable.from([]), { method: "GET" });
      const done = (handled: boolean) => resolve({ handled, status: got.status, type: got.type, disposition: got.disposition, body: Buffer.concat(got.chunks).toString("utf8") });
      res.on("finish", () => done(true));
      const [pathname, query = ""] = path.split("?");
      if (!c.handle(req as unknown as IncomingMessage, res as unknown as ServerResponse, pathname, new URL(`https://x.test${pathname}?${query}`), { operator, base: "/indexes", token: "s3cret" })) done(false);
    });
  const paths = ["/desk", "/desk/now", "/desk/record", "/desk/taken", "/desk/rules", "/api/desk/trades", "/api/desk/trades.csv"];
  for (const path of paths) assert.equal((await call(path, false)).handled, false, path);
  assert.equal(c.replay.peek(), null, "a refused call starts nothing");
  assert.equal((await call("/desk/else", true)).handled, false);

  // Now and Rules read what is held: neither starts the record being read
  const nowPage = await call("/desk", true);
  assert.deepEqual([nowPage.status, nowPage.type], [200, "text/html; charset=utf-8"]);
  assert.match(text(nowPage.body), /Operator view .*Reading Warming up .*The first reading is in progress\./);
  const part = await call("/desk/now", true);
  assert.ok(part.status === 200 && !part.body.includes("<html") && part.body.includes('class="tiles"'));
  assert.match(text((await call("/desk/rules", true)).body), /Measured when the record is read\./);
  assert.equal(c.replay.peek(), null);

  // Record starts it, and says so until it is there
  const waiting = await call("/desk/record", true);
  assert.deepEqual([waiting.status, /The record is being read\./.test(text(waiting.body))], [200, true]);
  await c.replay.pending;
  const record = await call("/desk/record?sort=contracts", true);
  assert.equal(record.status, 200);
  assert.match(text(record.body), new RegExp(`${many} prices taken on 1 ladder made .*Download ${many} rows \\(CSV\\) ${many} trades on the tape\\. .*1 to 50 of ${many}`));
  assert.match(record.body, /aria-sort="descending"><a href="\/indexes\/desk\/record\?k=s3cret&amp;sort=contracts&amp;dir=asc#taken"/);
  assert.match(text((await call("/desk/record?sort=profit", true)).body), /1 to 50 of/, "a sort that cannot be read falls back to the newest first on the page");

  const part2 = await call("/desk/taken?sort=contracts&dir=asc&offset=50&limit=3", true);
  assert.ok(part2.status === 200 && !part2.body.includes("<html"));
  assert.match(text(part2.body), new RegExp(`51 to 53 of ${many}`));
  const bad = await call("/desk/taken?sort=profit", true);
  assert.deepEqual([bad.status, JSON.parse(bad.body).error.slice(0, 12)], [400, "sort: one of"]);

  const listed = JSON.parse((await call("/api/desk/trades?sort=contracts&limit=2", true)).body);
  assert.deepEqual([listed.ok, listed.paper, listed.replayed, listed.taken, listed.held, listed.heldIsAll, listed.matched, listed.rows.map((x: { contracts: number }) => x.contracts)], [true, REPLAY_PAPER, ["2026-12-08"], many, many, true, many, [many, many - 1]]);
  assert.equal((await call("/api/desk/trades?limit=9999", true)).status, 400);
  const file = await call("/api/desk/trades.csv?side=buy", true);
  assert.deepEqual([file.status, file.type, file.disposition], [200, "text/csv; charset=utf-8", 'attachment; filename="prices-taken-tape-2026-12-08-to-2026-12-08.csv"']);
  assert.equal(file.body.trimEnd().split("\n").length, many + 1);
  assert.equal((await call("/api/desk/trades.csv?side=sell", true)).body.trimEnd().split("\n").length, 1);

  // the replay call carries what it always did: the newest of the list, and says it is not all of it
  const whole = JSON.parse((await call("/api/replay", true)).body);
  assert.deepEqual([whole.tape.taken.all.taken, whole.tape.list.length, whole.tape.listIsAll], [many, TRADES_LISTED, false]);
  assert.match(text((await call("/desk/rules", true)).body), /S&P 500, hourly 1 100% 100% 0\.00 points 0\.00 points Measured on 2026-12-08:/);
});
