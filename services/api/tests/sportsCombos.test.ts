/**
 * SPORTS VENUES, COMBOS: the record kept of Crypto.com's combo contracts while the exchange still
 * publishes them, and the two standing rules replayed on the tickets in it.
 *
 * The keeper: a combo read from the exchange's list, its trades read once and again only when
 * its tape moved, the picks' bids written when they change, the settlement feed read without a
 * line missed or written twice, and a start after a stop that writes nothing again.
 *
 * The replay: fills taken together as a ticket, the quote as the picks' bids multiplied
 * together, stake back and the limit at the reading that first meets each, which tickets are
 * counted, and the estimate set against the real purchases and sales.
 *
 * The list, ticker, trade and settlement shapes are the exchange's own, read on 16 November 2026.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SportsCollector } from "../src/sportsVenues/collector";
import { renderCombosHtml } from "../src/sportsVenues/combosHtml";
import { COMBO_FILES, ComboRecorder, comboFrom, comboOpenMs, comboTradeFrom, eventOfContract, loadComboRecord, nameGroups, pickWords, readComboData, settleCursorAt, tickFrom } from "../src/sportsVenues/combosRecord";
import {
  COMBO_BREAK_MS,
  COMBO_FEE,
  COMBO_OVER_AFTER_MS,
  COMBO_REPLAY_VERSION,
  comboGroup,
  comboProduct,
  comboQuote,
  pickBandOf,
  readingAfter,
  replayCombos,
  runComboTicket,
  salesOf,
  spreadOf,
  ticketsOf,
  unbrokenTo,
  type ComboData,
  type ComboFill,
  type ComboLeg,
} from "../src/sportsVenues/combosReplay";
import { PAYOUT, buyFee, netBid, stakeCharged } from "../src/sportsVenues/lockMath";

const HOST = "https://cdc.test";
const A = "NX.F.OPT.NBA-00001-261116-M.O.1.2.20270731";
const B = "NX.F.OPT.NFL-00001-261116-M.O.1.129.20270301";
const D = "NX.F.OPT.NHL-00003-261116-M.O.1.7.20270731";
const A2 = "NX.F.OPT.NBA-00001-261116-M.O.1.453.20270731";
const C1 = "NX.F.OPT.COMBOS-20261116.O.1.44000001";
const C2 = "NX.F.OPT.COMBOS-20261116.O.1.44000002";
const C3 = "NX.F.OPT.COMBOS-20261116.O.1.44000003";

const listed = (symbol: string, picks: Array<[string, "BUY" | "SELL"]>, details = true) => ({
  symbol,
  inst_type: "EVENT_COMBO",
  tradable: true,
  ...(details
    ? {
        event_details: {
          metaData: { VERSION: "3.0", FEED_TYPE: "COMBOS", COMBO_LIST: JSON.stringify(picks.map(([s, side]) => ({ symbol: s, side, securityId: "x" }))) },
          attributes: { OPEN_TIME: "20261116-22:23:35.368" },
        },
      }
    : {}),
});

test("a combo as the exchange lists it: its picks with the side each was taken on, when it was made, and nothing where the listing does not say", () => {
  const c = comboFrom(listed(C1, [[A, "BUY"], [B, "SELL"]]));
  assert.deepEqual(c, { symbol: C1, openMs: Date.UTC(2026, 10, 16, 22, 23, 35, 368), picks: [{ symbol: A, sell: false }, { symbol: B, sell: true }] });
  // listed seconds after it was made, before its details are there
  assert.equal(comboFrom(listed(C1, [], false)), null);
  assert.equal(comboFrom(listed(C1, [[A, "BUY"]])), null, "one pick is not a combo");
  assert.equal(comboFrom({ ...listed(C1, [[A, "BUY"], [B, "BUY"]]), inst_type: "BINARY_OPTION" }), null);
  const odd = listed(C1, [[A, "BUY"], [B, "BUY"]]);
  odd.event_details!.metaData.COMBO_LIST = JSON.stringify([{ symbol: A, side: "BUY" }, { symbol: B, side: "HOLD" }]);
  assert.equal(comboFrom(odd), null, "a side that is neither BUY nor SELL");
  odd.event_details!.metaData.COMBO_LIST = "not json";
  assert.equal(comboFrom(odd), null);
  assert.equal(comboOpenMs("20261116-22:23:35"), Date.UTC(2026, 10, 16, 22, 23, 35));
  assert.equal(comboOpenMs("yesterday"), 0);
});

test("a trade, a ticker line, a pick's game, names in groups that fit one address, and the feed's cursor", () => {
  assert.deepEqual(comboTradeFrom(C1, { d: "179", t: 1794859353161, q: "37.74", p: "0.510", s: "buy" }), { symbol: C1, id: "179", atMs: 1794859353161, price: 0.51, contracts: 37.74, sell: false });
  assert.equal(comboTradeFrom(C1, { d: "179", t: 1, q: "1073.00", p: "0.780", s: "sell" })?.sell, true);
  for (const bad of [{ t: 1, q: "1", p: "0.5", s: "buy" }, { d: "1", t: 1, q: "0", p: "0.5", s: "buy" }, { d: "1", t: 1, q: "1", p: "1.00", s: "buy" }, { d: "1", t: 1, q: "1", p: "0.5", s: "cross" }]) assert.equal(comboTradeFrom(C1, bad), null);
  assert.deepEqual(tickFrom({ i: A, b: "0.32", k: "0.33", a: null }), [0.32, 0.33, null]);
  assert.deepEqual(tickFrom({ i: A, b: null, k: "1.00", a: "0" }), [null, null, null], "nothing at $0 or $1 is a price");
  assert.equal(eventOfContract(A), "NBA-00001-261116-M");
  assert.equal(eventOfContract("NX.F.OPT.USD-YEN.I.6.5.20260818"), "USD-YEN");
  assert.equal(eventOfContract("fff4ab63-568b-42f9-a6d3-4c1044d0c6bd"), "");
  const names = Array.from({ length: 205 }, (_, i) => `NX.F.OPT.NBA-00001-261116-M.O.1.${i}.20270731`);
  const groups = nameGroups(names);
  assert.deepEqual(groups.flat(), names);
  assert.ok(groups.every((g) => g.length <= 90 && g.join(",").length <= 3_800), "the exchange answers HTTP 414 past about 4,300 characters");
  assert.equal(nameGroups(names, 90, 100).every((g) => g.length <= 2), true);
  // the exchange's own cursor after a line settled at 1787092800998 ms
  assert.equal(settleCursorAt(1787092800998), "MTc4NzA5MjgwMDk5ODAwMDAwMA");
  assert.equal(pickWords("Los Angeles Chargers vs Baltimore Ravens ; Keaton Mitchell Total Receptions 3+ ; M&T Bank Stadium ; 261117"), "Keaton Mitchell Total Receptions 3+ (Los Angeles Chargers vs Baltimore Ravens)");
  assert.equal(pickWords("College Football Playoff Qualifiers ; Georgia"), "Georgia (College Football Playoff Qualifiers)");
  assert.equal(pickWords("Something"), "Something");
});

// ---------------------------------------------------------------------------
// the keeper against an exchange that behaves as the real one was seen to
// ---------------------------------------------------------------------------

interface FakeTrade {
  d: string;
  t: number;
  q: string;
  p: string;
  s: "buy" | "sell";
}
class FakeExchange {
  combos: unknown[] = [];
  trades = new Map<string, FakeTrade[]>();
  tickers = new Map<string, Record<string, unknown>>();
  settled: Array<{ i: string; v: string; t: number }> = [];
  events = new Map<string, unknown[]>();
  calls: string[] = [];
  listPage = 2;

  fetch: typeof fetch = async (input) => {
    const url = new URL(String(input));
    this.calls.push(`${url.pathname.split("/").pop()}?${url.searchParams.toString()}`);
    const ok = (data: unknown[], next: string | null = null) => new Response(JSON.stringify({ code: 0, result: { data, next_cursor: next } }), { status: 200 });
    const bad = (message: string) => new Response(JSON.stringify({ code: 40004, message }), { status: 400 });
    const q = url.searchParams;
    if (url.pathname.endsWith("/get-instruments") && q.get("inst_type") === "EVENT_COMBO") {
      const from = Number(q.get("cursor") ?? 0);
      const page = this.combos.slice(from, from + this.listPage);
      return ok(page, from + this.listPage < this.combos.length ? String(from + this.listPage) : null);
    }
    if (url.pathname.endsWith("/get-instruments")) {
      const rows = this.events.get(q.get("event_symbol") ?? "");
      return rows ? ok(rows) : bad("Invalid event_symbol");
    }
    if (url.pathname.endsWith("/get-tickers")) {
      // a name that has settled is left out of the answer
      return ok((q.get("instrument_names") ?? "").split(",").flatMap((n) => (this.tickers.has(n) ? [{ i: n, ...this.tickers.get(n) }] : [])));
    }
    if (url.pathname.endsWith("/get-trades")) {
      const rows = this.trades.get(q.get("instrument_name") ?? "");
      if (!rows) return bad("Invalid instrument_name");
      const end = Number(q.get("end_ts") ?? Infinity);
      // newest first, at most `count`
      return ok([...rows].filter((r) => r.t <= end).sort((a, b) => b.t - a.t).slice(0, Number(q.get("count"))).map((r) => ({ ...r, i: q.get("instrument_name") })));
    }
    if (url.pathname.endsWith("/get-expired-settlement-price")) {
      const after = Number(Buffer.from(q.get("cursor") ?? "", "base64").toString()) / 1e6;
      const rows = this.settled.filter((r) => r.t > after).slice(0, Number(q.get("limit")));
      // the exchange's own next cursor is the last line's moment, whatever else settled in it
      return ok(rows, rows.length ? settleCursorAt(rows[rows.length - 1].t) : null);
    }
    return new Response("not found", { status: 404 });
  };
}

const lines = (dir: string, name: keyof typeof COMBO_FILES): Array<Record<string, unknown>> => {
  try {
    return readFileSync(join(dir, COMBO_FILES[name]), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
const single = (symbol: string, name: string, start: string) => ({ symbol, display_name: name, event_details: { metaData: { LEAGUE: "NBA", EVENT_DATE: start, PREDICT_MARKET_TYPE: "Player Prop", PREDICT_CONTRACT_TYPE: "Total Points" } } });

test("the keeper: a combo written once with its picks, its trades read again only when its tape moved, bids written when they change, and a start after a stop that writes nothing twice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "combos-keeper-"));
  const ex = new FakeExchange();
  let now = Date.parse("2026-11-16T23:00:00Z");
  ex.combos = [listed(C1, [[A, "BUY"], [B, "BUY"]]), listed(C2, [[A, "BUY"], [D, "SELL"]]), listed(C3, [], false)];
  ex.trades.set(C1, [{ d: "t1", t: now - 60_000, q: "100.00", p: "0.200", s: "buy" }]);
  ex.trades.set(C2, []);
  ex.trades.set(C3, []);
  ex.tickers.set(C1, { a: "0.200", w: "100.00", t: now });
  ex.tickers.set(C2, { a: null, w: "0", t: now });
  ex.tickers.set(C3, { a: null, w: "0", t: now });
  ex.tickers.set(A, { b: "0.40", k: "0.42", a: "0.41" });
  ex.tickers.set(B, { b: "0.50", k: "0.52", a: null });
  ex.tickers.set(D, { b: "0.30", k: "0.33", a: "0.30" });
  ex.events.set("NBA-00001-261116-M", [single(A, "Magic vs Celtics ; Jayson Tatum Total Points 35+ ; 261116", "2026-11-17T00:00:00+00:00"), single(A2, "Magic vs Celtics ; Franz Wagner Total Points 5+ ; 261116", "2026-11-17T00:00:00+00:00")]);
  ex.events.set("NFL-00001-261116-M", [single(B, "Los Angeles Chargers vs Baltimore Ravens ; Keaton Mitchell Total Receptions 3+ ; M&T Bank Stadium ; 261117", "2026-11-17T01:15:00+00:00")]);
  const make = () => new ComboRecorder({ dir, fetchImpl: ex.fetch, host: HOST, now: () => now, settlePage: 3 });
  const rec = make();
  await rec.load();

  const first = await rec.sweep();
  assert.deepEqual({ listed: first.listed, fresh: first.fresh, withoutPicks: first.withoutPicks, trades: first.trades, failed: first.failed }, { listed: 2, fresh: 2, withoutPicks: 1, trades: 1, failed: 0 });
  assert.deepEqual(lines(dir, "combos").map((c) => [c.s, c.picks]), [[C1, [[A, "B"], [B, "B"]]], [C2, [[A, "B"], [D, "S"]]]]);
  assert.deepEqual(lines(dir, "trades"), [{ s: C1, d: "t1", t: now - 60_000, p: 0.2, q: 100, sell: false }]);
  // the picks named are the ones in a combo: the other contract of the same game is not kept, and a game the exchange does not know is passed over
  assert.deepEqual(lines(dir, "picks").map((p) => [p.i, p.event, p.start]).sort(), [[A, "NBA-00001-261116-M", Date.parse("2026-11-17T00:00:00Z")], [B, "NFL-00001-261116-M", Date.parse("2026-11-17T01:15:00Z")]]);

  assert.deepEqual(await rec.tick(), { picks: 3, changed: 3, failed: 0 });
  assert.deepEqual(lines(dir, "ticks"), [{ t: now, q: { [A]: [0.4, 0.42, 0.41], [B]: [0.5, 0.52, null], [D]: [0.3, 0.33, 0.3] } }]);
  now += 60_000;
  assert.deepEqual(await rec.tick(), { picks: 3, changed: 0, failed: 0 }, "nothing moved: no line");
  ex.tickers.set(A, { b: "0.56", k: "0.58", a: "0.41" });
  now += 60_000;
  await rec.tick();
  assert.deepEqual(lines(dir, "ticks")[1], { t: now, q: { [A]: [0.56, 0.58, 0.41] } });

  // a sweep with nothing new: the list and the tickers are asked for, no tape is
  ex.calls = [];
  ex.tickers.set(C1, { a: "0.200", w: "100.00", t: now });
  const quiet = await rec.sweep();
  assert.deepEqual({ fresh: quiet.fresh, tradesRead: quiet.tradesRead, trades: quiet.trades }, { fresh: 0, tradesRead: 0, trades: 0 });
  assert.equal(ex.calls.filter((c) => c.startsWith("get-trades")).length, 0, "the ticker's own time moving is not a trade");

  // the holder sells: the contracts traded move, that tape alone is read, the one new trade is written; the third combo has its picks now
  ex.trades.get(C1)!.push({ d: "t2", t: now, q: "100.00", p: "0.280", s: "sell" });
  ex.tickers.set(C1, { a: "0.280", w: "200.00", t: now });
  ex.combos[2] = listed(C3, [[A, "BUY"], [A2, "BUY"]]);
  ex.tickers.set(A2, { b: "0.90", k: "0.92", a: null });
  ex.calls = [];
  const moved = await rec.sweep();
  assert.deepEqual({ fresh: moved.fresh, trades: moved.trades }, { fresh: 1, trades: 1 });
  assert.deepEqual(ex.calls.filter((c) => c.startsWith("get-trades")).map((c) => new URLSearchParams(c.split("?")[1]).get("instrument_name")).sort(), [C1, C3]);
  assert.deepEqual(lines(dir, "trades").map((t) => [t.d, t.sell]), [["t1", false], ["t2", true]]);
  assert.ok(lines(dir, "picks").some((p) => p.i === A2), "a pick that joins a combo later is named then");

  // a combo that settled between the list and the read of its tape: the exchange no longer knows it, and that is not a failure
  ex.trades.delete(C2);
  ex.tickers.set(C2, { a: "0.100", w: "5.00", t: now });
  assert.equal((await rec.sweep()).failed, 0);

  // stopped and started again: everything is read back, the tapes are read once more and nothing is written twice
  const again = make();
  await again.load();
  const back = await again.sweep();
  assert.deepEqual({ fresh: back.fresh, trades: back.trades }, { fresh: 0, trades: 0 });
  assert.equal(lines(dir, "combos").length, 3);
  assert.equal(lines(dir, "trades").length, 2);
  await again.tick();
  assert.equal(lines(dir, "ticks").length, 3, "the bids already written are not written again; the pick added since is");
  assert.deepEqual(Object.keys(lines(dir, "ticks")[2].q as object), [A2]);
});

test("the keeper and the settlement feed: every line once, though the exchange's own cursor skips lines that share a millisecond with the end of a page", async () => {
  const dir = mkdtempSync(join(tmpdir(), "combos-settle-"));
  const ex = new FakeExchange();
  let now = Date.parse("2026-11-17T04:00:00Z");
  const t0 = now - 3_600_000;
  // seven lines; the third and fourth share a millisecond and a page of three ends between them
  ex.settled = [
    { i: "old", v: "1.000", t: now - 30 * 3_600_000 },
    { i: "s1", v: "0.000", t: t0 },
    { i: "s2", v: "1.000", t: t0 + 5 },
    { i: "s3", v: "0.000", t: t0 + 9 },
    { i: "s4", v: "1.00", t: t0 + 9 },
    { i: "s5", v: "0.580", t: t0 + 20 },
    { i: "s6", v: "0.000", t: t0 + 20 },
    { i: "s7", v: "0.000", t: t0 + 31 },
  ];
  const make = () => new ComboRecorder({ dir, fetchImpl: ex.fetch, host: HOST, now: () => now, settlePage: 3 });
  const rec = make();
  await rec.load();
  assert.equal((await rec.sweep()).settled, 7, "from a day back: the line of thirty hours ago is not read");
  assert.deepEqual(lines(dir, "settle").map((r) => r.i), ["s1", "s2", "s3", "s4", "s5", "s6", "s7"]);
  assert.deepEqual(lines(dir, "settle")[4], { i: "s5", v: 0.58, t: t0 + 20 });

  // nothing new: nothing written
  assert.equal((await rec.sweep()).settled, 0);
  // one more in the millisecond the feed ended on, and one after
  ex.settled.push({ i: "s8", v: "1.000", t: t0 + 31 }, { i: "s9", v: "0.000", t: t0 + 40 });
  now += 60_000;
  assert.equal((await rec.sweep()).settled, 2);
  // after a stop the feed is taken up where it was left: at most the last millisecond's lines come again, and the reader keeps the first of each
  ex.settled.push({ i: "s10", v: "1.000", t: t0 + 50 });
  const again = make();
  await again.load();
  await again.sweep();
  const ids = lines(dir, "settle").map((r) => r.i as string);
  assert.deepEqual([...new Set(ids)], ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8", "s9", "s10"]);
  assert.ok(ids.length <= 11, "a restart writes again no more than the last millisecond");
  const data = await readComboData(dir);
  assert.equal(data.settled.size, 10);
  assert.deepEqual(data.settled.get("s5"), { value: 5800, atMs: t0 + 20 });
});

// ---------------------------------------------------------------------------
// the replay
// ---------------------------------------------------------------------------

const buy = (atMs: number, price: number, qty: number): ComboFill => ({ atMs, price, qty, sell: false });
const sell = (atMs: number, price: number, qty: number): ComboFill => ({ atMs, price, qty, sell: true });

test("tickets and sales off a combo's tape: fills within a second are one purchase at what they cost together, and a sale of a ticket's contracts is that ticket sold whole", () => {
  const fills = [buy(1_000, 60, 23_585), buy(1_000, 50, 100), buy(5_000, 2_000, 10_000), sell(9_000, 2_800, 6_000), sell(9_400, 2_700, 4_000), buy(9_500, 3_000, 500), sell(20_000, 100, 777)];
  const tickets = ticketsOf(C1, fills);
  // 235.85 at 0.6 cents and 1.00 at 0.5 cents: 0.5996 cents a contract, taken up to the next hundredth of a cent
  assert.deepEqual(tickets, [
    { combo: C1, atMs: 1_000, qty: 23_685, price: 60 },
    { combo: C1, atMs: 5_000, qty: 10_000, price: 2_000 },
    { combo: C1, atMs: 9_500, qty: 500, price: 3_000 },
  ]);
  const sales = salesOf(fills, tickets);
  // 60 and 40 contracts within a second are one sale of 100, at what the two fills fetched together
  assert.deepEqual(sales.map((s) => [s.atMs, s.qty, s.price, s.ticket?.atMs ?? null]), [[9_000, 10_000, 2_760, 5_000], [20_000, 777, 100, null]]);
  // a buy between two sales parts them, and a sale parts two buys
  assert.equal(ticketsOf(C1, [buy(0, 100, 100), sell(100, 100, 100), buy(200, 100, 100)]).length, 2);
  // a ticket is sold once: two sales of the same size are two tickets, the later ticket first
  const twice = ticketsOf(C1, [buy(0, 100, 100), buy(5_000, 200, 100)]);
  assert.deepEqual(salesOf([buy(0, 100, 100), buy(5_000, 200, 100), sell(9_000, 300, 100), sell(19_000, 300, 100)], twice).map((s) => s.ticket?.atMs), [5_000, 0]);
});

/** Readings a minute apart from T; picks' books given as [reading, bid, offer] in cents. */
const T = Date.parse("2026-11-16T23:00:00Z");
const MIN = 60_000;
function dataOf(given: { readings: number; ticks: Record<string, Array<[number, number, number]>>; combos: Record<string, ComboLeg[]>; trades?: Record<string, ComboFill[]>; settled?: Record<string, [number, number]>; starts?: Record<string, number> }): ComboData {
  const names = new Map<string, { name: string; event: string; league: string; startMs: number }>();
  for (const [symbol, startMs] of Object.entries(given.starts ?? {})) names.set(symbol, { name: `pick ${symbol.slice(10, 13)} ${symbol.split(".")[6]}`, event: symbol.slice(9).split(".O.")[0], league: "NBA", market: symbol.includes("FUT") ? "Team Future" : "Game Line", startMs });
  return {
    readings: Array.from({ length: given.readings }, (_, i) => T + i * MIN),
    ticks: new Map(Object.entries(given.ticks).map(([s, rows]) => [s, { at: rows.map((r) => r[0]), bid: rows.map((r) => Math.round(r[1] * 100)), ask: rows.map((r) => Math.round(r[2] * 100)) }])),
    combos: new Map(Object.entries(given.combos)),
    trades: new Map(Object.entries(given.trades ?? {})),
    settled: new Map(Object.entries(given.settled ?? {}).map(([s, [value, atMs]]) => [s, { value, atMs }])),
    names,
  };
}
const LEGS: ComboLeg[] = [{ symbol: A, sell: false }, { symbol: B, sell: false }];

test("the quote: the picks' bids multiplied together, a pick taken against at a dollar less its offer, a settled pick at what it settled at, and none where a pick has no bid", () => {
  const data = dataOf({
    readings: 8,
    ticks: { [A]: [[0, 40, 42], [3, 56, 58], [5, 0, 0], [6, 20, 22]], [B]: [[0, 50, 52]], [D]: [[1, 30, 33]] },
    combos: {},
    settled: { [B]: [PAYOUT, T + 7 * MIN - 1] },
  });
  assert.equal(comboQuote(data, LEGS, 0), 2_000, "40 cents times 50 cents");
  assert.equal(comboProduct(data, LEGS, 0, "offer"), 0.42 * 0.52);
  assert.equal(comboQuote(data, LEGS, 3), 2_800);
  assert.equal(comboQuote(data, LEGS, 4), 2_800, "a price stands until the next change");
  assert.equal(comboQuote(data, LEGS, 5), 0, "a pick with no bid: no quote");
  assert.equal(comboProduct(data, LEGS, 5, "bid"), null);
  assert.equal(comboQuote(data, LEGS, 6), 1_000);
  assert.equal(comboQuote(data, LEGS, 7), 2_000, "the second pick has come in: the ticket is worth the first pick's bid");
  // against the third pick: sold at a dollar less its offer, bought at a dollar less its bid
  const against: ComboLeg[] = [{ symbol: A, sell: false }, { symbol: D, sell: true }];
  assert.equal(comboQuote(data, against, 0), 0, "the third pick was not read yet");
  assert.equal(comboQuote(data, against, 1), 2_680, "40 cents times 67 cents");
  assert.ok(Math.abs((comboProduct(data, against, 1, "offer") as number) - 0.42 * 0.7) < 1e-12);
  // down to the combo's tick of a tenth of a cent
  const fine = dataOf({ readings: 1, ticks: { [A]: [[0, 33, 34]], [B]: [[0, 33, 34]] }, combos: {} });
  assert.equal(comboQuote(fine, LEGS, 0), 1_080, "10.89 cents, down to 10.8");
  // a pick that settled at nothing: the ticket is worth nothing, which is no quote
  const dead = dataOf({ readings: 2, ticks: { [A]: [[0, 40, 42]], [B]: [[0, 50, 52]] }, combos: {}, settled: { [A]: [0, T + 30_000] } });
  assert.equal(comboProduct(dead, LEGS, 1, "bid"), 0);
  assert.equal(comboQuote(dead, LEGS, 1), 0);
  assert.equal(comboQuote(data, LEGS, 0, 50), 1_000, "the share of the product taken as the quote");
  assert.equal(readingAfter(data.readings, T - 1), 0);
  assert.equal(readingAfter(data.readings, T), 1, "the first reading after, not at");
  assert.equal(readingAfter(data.readings, T + 99 * MIN), 8);
});

test("one ticket under the rules: stake back at the first quote that returns what it cost by selling 80% or less, the limit at the first quote worth half or less, and nothing after the combo has settled", () => {
  // 100 contracts at 20 cents. The fee to buy is 0.07 x 0.20 x 0.80 = 1.12 cents a contract: $21.12 in all.
  const ticket = { combo: C1, atMs: T + 90_000, qty: 10_000, price: 2_000 };
  assert.equal(buyFee(COMBO_FEE, 2_000), 112);
  assert.equal(stakeCharged(ticket, COMBO_FEE), 21_120_000);
  // Stake back needs 26.40 cents a contract after the fee on 80 contracts. A quote of 27 cents leaves 25.62; 28 cents leaves 26.58.
  assert.equal(netBid(COMBO_FEE, 2_700), 2_562);
  assert.equal(netBid(COMBO_FEE, 2_800), 2_658);
  const data = dataOf({
    readings: 9,
    // 20 cents when bought, 27 at the third reading, 28 at the fourth, 12 at the sixth, 10 at the seventh
    ticks: { [A]: [[0, 40, 42], [2, 54, 56], [3, 56, 58], [5, 24, 26], [6, 20, 22]], [B]: [[0, 50, 52]] },
    combos: { [C1]: LEGS },
  });
  const settledAt = T + 8 * MIN - 1;
  const run = runComboTicket(data, LEGS, ticket, settledAt, 0);
  assert.equal(run.stake, 21_120_000);
  assert.equal(run.hold, 0);
  assert.equal(run.noBack, false);
  // 79.46 contracts at 26.58 cents: $21.12 and a fraction, with 20.54 contracts left riding
  assert.deepEqual(run.back, { kind: "back", atMs: T + 3 * MIN, quote: 2_800, sold: 7_946, cash: 7_946 * 2_658 });
  assert.ok(run.back!.cash >= run.stake && run.back!.cash - run.stake < 2_658);
  // The limit: the whole ticket worth $10.56 or less, 10.56 cents a contract after the fee. 12 cents leaves 11.26; 10 cents leaves 9.37.
  assert.equal(netBid(COMBO_FEE, 1_200), 1_126);
  assert.deepEqual(run.limit, { kind: "limit", atMs: T + 6 * MIN, quote: 1_000, sold: 10_000, cash: 10_000 * 937 });
  assert.equal(run.first, run.back, "with both set, the one that came first");
  assert.equal(run.best, 2_658);
  // at the first reading after it was bought it would have sold for 27 cents less the fee
  assert.equal(run.soon, 2_562);
  // two readings after the 28 cents the quote was 12: a holder who looked five minutes late had missed it
  assert.equal(run.backShut, true);
  // where the price stays up for the five minutes, the chance has not gone
  const stays = dataOf({ readings: 12, ticks: { [A]: [[0, 40, 42], [3, 56, 58], [9, 20, 22]], [B]: [[0, 50, 52]] }, combos: {} });
  const kept = runComboTicket(stays, LEGS, ticket, T + 11 * MIN, 0);
  assert.deepEqual([kept.back?.atMs, kept.backShut, kept.limit?.atMs], [T + 3 * MIN, false, T + 9 * MIN]);

  // settled before the fourth reading: the 28 cents is never seen
  const early = runComboTicket(data, LEGS, ticket, T + 3 * MIN - 1, 0);
  assert.deepEqual([early.back, early.limit, early.first], [null, null, null]);
  // followed from the first reading after the purchase: one bought after the 28 cents had gone never sees it
  const late = runComboTicket(data, LEGS, { ...ticket, atMs: T + 4 * MIN + 1 }, settledAt, 0);
  assert.equal(late.back, null);
  assert.equal(late.first?.kind, "limit");
  // and one bought at the very moment of a reading is followed from the next
  assert.equal(runComboTicket(data, LEGS, { ...ticket, atMs: T + 3 * MIN }, settledAt, 0).back?.atMs, T + 4 * MIN);

  // bought so high that stake back would need more than any quote that counts
  const dear = { combo: C1, atMs: T + 90_000, qty: 10_000, price: 8_200 };
  const high = dataOf({ readings: 4, ticks: { [A]: [[0, 90, 91], [2, 99, 100], [3, 99.5, 100]], [B]: [[0, 91, 92], [2, 100, 0]] }, combos: {}, settled: { [B]: [PAYOUT, T + 2 * MIN - 1] } });
  const none = runComboTicket(high, LEGS, dear, T + 9 * MIN, PAYOUT);
  assert.equal(none.noBack, true);
  assert.equal(none.back, null);
  assert.equal(none.hold, 10_000 * PAYOUT);
  // a quote over 99 cents does not count: the best seen is the 99
  assert.equal(none.best, netBid(COMBO_FEE, 9_900));

  // a quote under 1 cent does not count, so a limit under it is never taken
  const cheap = dataOf({ readings: 4, ticks: { [A]: [[0, 10, 11], [2, 4, 5]], [B]: [[0, 20, 21]] }, combos: {} });
  const faded = runComboTicket(cheap, LEGS, { combo: C1, atMs: T + 30_000, qty: 100_000, price: 220 }, T + 9 * MIN, 0);
  assert.equal(comboQuote(cheap, LEGS, 2), 80);
  assert.equal(faded.limit, null);
});

test("the record replayed: which tickets are counted, how they finished, what each rule leaves, the estimate against the real trades, and the sales holders made", () => {
  const starts = { [A]: T + 60 * MIN, [B]: T + 135 * MIN, [D]: T + 60 * MIN, [A2]: T + 60 * MIN };
  const end = 500; // readings: the record runs eight hours and twenty minutes
  const LATE = "NX.F.OPT.NBA-00009-261117-M.O.1.2.20270731";
  const NONAME = "NX.F.OPT.TENNIS-00001-261116-M.O.1.1.20270731";
  const FUTURE = "NX.F.OPT.NBAFUT-00001-270601-M.O.1.1.20270731";
  const data = dataOf({
    readings: end,
    ticks: {
      [A]: [[0, 40, 42], [3, 56, 58], [5, 24, 26], [6, 20, 22], [20, 60, 62]],
      [B]: [[0, 50, 52]],
      [D]: [[0, 30, 33]],
      [A2]: [[0, 90, 92]],
      [LATE]: [[0, 50, 52]],
      [NONAME]: [[0, 50, 52]],
      [FUTURE]: [[0, 50, 52]],
    },
    combos: {
      [C1]: LEGS,
      [C2]: [{ symbol: B, sell: false }, { symbol: D, sell: true }],
      [C3]: [{ symbol: A, sell: false }, { symbol: A2, sell: false }],
      late: [{ symbol: A, sell: false }, { symbol: LATE, sell: false }],
      noname: [{ symbol: A, sell: false }, { symbol: NONAME, sell: false }],
      unsettled: LEGS,
      old: LEGS,
      trip: LEGS,
      future: [{ symbol: A, sell: false }, { symbol: FUTURE, sell: false }],
    },
    trades: {
      // a pick on who wins the title: its "game" was weeks ago and it settles in June, unless the other pick misses tonight
      future: [buy(T + 2 * MIN + 1, 2_200, 1_000)],
      // bought at the second minute at the product of the offers, and sold whole two minutes on at the product of the bids
      [C1]: [buy(T + 90_000, 2_180, 10_000), sell(T + 3 * MIN + 30_000, 2_800, 10_000)],
      // bought before the record began
      old: [buy(T - 5 * MIN, 2_000, 5_000)],
      // bought and sold again three seconds later, a tenth higher: not a ticket
      trip: [buy(T + 2 * MIN + 1, 2_000, 50_000), sell(T + 2 * MIN + 3_001, 2_200, 50_000)],
      // 50 cents times 67 cents: bought a little over the product of the offers (52 x 70 = 36.4)
      [C2]: [buy(T + 2 * MIN + 1, 3_700, 2_000)],
      // same game
      [C3]: [buy(T + 10 * MIN + 1, 2_500, 4_000), sell(T + 30 * MIN, 5_000, 1_000)],
      late: [buy(T + 2 * MIN + 1, 2_200, 1_000)],
      noname: [buy(T + 2 * MIN + 1, 2_200, 1_000)],
      unsettled: [buy(T + 2 * MIN + 1, 2_200, 1_000)],
    },
    settled: {
      [A]: [0, T + 200 * MIN],
      [B]: [PAYOUT, T + 330 * MIN],
      [D]: [0, T + 220 * MIN],
      [A2]: [PAYOUT, T + 210 * MIN],
      [C1]: [0, T + 200 * MIN + 5],
      [C2]: [PAYOUT, T + 330 * MIN + 5],
      [C3]: [0, T + 200 * MIN + 5],
      late: [0, T + 200 * MIN + 5],
      noname: [0, T + 200 * MIN + 5],
      old: [0, T + 200 * MIN + 5],
      trip: [0, T + 200 * MIN + 5],
      future: [0, T + 200 * MIN + 5],
    },
    starts: { ...starts, [LATE]: T + (end - 1) * MIN - COMBO_OVER_AFTER_MS + 1, [FUTURE]: T - 30 * 24 * 60 * MIN },
  });
  const r = replayCombos(data, { builtAt: "2026-11-17T09:00:00.000Z" });
  assert.equal(r.v, COMBO_REPLAY_VERSION);
  assert.deepEqual([r.fromMs, r.toMs, r.readings, r.longestGapMs], [T, T + (end - 1) * MIN, end, MIN]);
  assert.deepEqual(r.seen, { combos: 9, settled: 8, buys: 9, sells: 3, buyQty: 75_000, sellQty: 61_000, buyMicro: 5_000 * 2_000 + 10_000 * 2_180 + 2_000 * 3_700 + 4_000 * 2_500 + 4 * 1_000 * 2_200 + 50_000 * 2_000, sellMicro: 10_000 * 2_800 + 1_000 * 5_000 + 50_000 * 2_200 });
  // nine purchases: one before the record, one sold again within a minute for more, one with a game that started under five hours
  // before the record ends, one with a pick the list did not name, one with a pick on a season-long market (it settled at $0 tonight
  // because its other pick missed, and is still not counted), one over and not settled, three counted
  assert.deepEqual(r.tickets, { all: 9, before: 1, trips: 1, unnamed: 1, futures: 1, open: 1, unread: 0, unsettled: 1, counted: 3, followed: 3 });
  // a record with no break in it: one stretch, on for all of it, and every counted ticket followed
  assert.deepEqual([r.onMs, r.stretches], [(end - 1) * MIN, 1]);
  assert.deepEqual(r.apartAll, { n: r.apart.n, qty: r.apart.qty, stake: r.apart.stake, zero: r.apart.zero, full: r.apart.full, part: r.apart.part, hold: r.apart.hold });

  // what happened to them, nothing estimated: all three, and the one whose picks share a game
  assert.deepEqual([r.all.n, r.all.zero, r.all.full, r.all.part, r.all.hold], [3, 2, 1, 0, 2_000 * PAYOUT]);
  assert.deepEqual(r.same, { n: 1, qty: 4_000, stake: stakeCharged({ qty: 4_000, price: 2_500 }, COMBO_FEE), zero: 1, full: 0, part: 0, hold: 0 });
  // the rules are replayed on the two whose picks are in different games
  const t = r.apart;
  assert.deepEqual([t.n, t.zero, t.full, t.part], [2, 1, 1, 0]);
  assert.equal(t.stake + r.same.stake, r.all.stake);
  // C1's ticket, 100 contracts at 21.8 cents: the 28 cents of the fourth reading returns the stake by selling 84.02 contracts,
  // more than 80: not yet. No later quote does. It cost 22.99 cents a contract with the fee, so the limit is 11.50 after the fee:
  // the 12 cents of the sixth reading leaves 11.26 and the limit takes it there.
  const c1 = runComboTicket(data, LEGS, { combo: C1, atMs: T + 90_000, qty: 10_000, price: 2_180 }, T + 200 * MIN + 5, 0);
  assert.equal(c1.back, null);
  assert.deepEqual(c1.limit, { kind: "limit", atMs: T + 5 * MIN, quote: 1_200, sold: 10_000, cash: 10_000 * 1_126 });
  // C2's ticket came in and no rule touched it: its quote never moved from 33.5 cents
  assert.deepEqual([t.back, t.backShut, t.noBack, t.limit, t.limitZero, t.limitFull], [0, 0, 0, 1, 1, 0]);
  assert.deepEqual([t.bothBack, t.bothLimit], [0, 1]);
  assert.deepEqual([t.zero, t.backNothing, t.limitNothing, t.bothNothing], [1, 1, 0, 0], "held, one ends with nothing; with the limit, none");
  assert.deepEqual([t.limitCash, t.limitZeroCash, t.limitZeroStake], [c1.limit!.cash, c1.limit!.cash, c1.stake]);
  assert.equal(t.limitEnd, c1.limit!.cash + 2_000 * PAYOUT);
  assert.equal(t.bothEnd, t.limitEnd);
  assert.equal(t.backEnd, t.hold);
  // both were worth more than they cost at some reading (C2 once the pick it was taken against had missed)
  assert.deepEqual([t.ahead, t.zeroAhead, t.zeroDouble], [2, 1, 0]);
  // at the first reading after the purchase: C1 20 cents (40 x 50), C2 33.5, each less the fee
  assert.deepEqual([t.soonN, t.soonWorth, t.soonStake], [2, 10_000 * netBid(COMBO_FEE, 2_000) + 2_000 * netBid(COMBO_FEE, 3_350), t.stake]);
  // by the number of picks
  assert.deepEqual([r.bands["2"].n, r.bands["3"].n, r.bands["2"].limit], [2, 0, 1]);
  assert.equal(comboGroup(LEGS, data.names), "apart");
  assert.equal(comboGroup([{ symbol: A, sell: false }, { symbol: A2, sell: true }], data.names), "same");
  assert.deepEqual([pickBandOf(2), pickBandOf(5), pickBandOf(6), pickBandOf(20)], ["2", "5", "6", "6"]);

  // the estimate against the trades: C1 bought at 21.8 over 42 x 52 = 21.84, sold at 28 over 56 x 50 = 28;
  // C2 bought at 37 over 52 x 70 = 36.4; four others bought at 22 over 21.84. The purchase before the record has no reading to be
  // set against, and the one sold again within a minute is not a purchase.
  assert.deepEqual(r.check.apart.bought, { n: 6, low: 1_007, mid: 1_007, high: 1_007 });
  assert.deepEqual(r.check.apart.sold, { n: 1, low: 1_000, mid: 1_000, high: 1_000 });
  // picks sharing a game: bought at 25 cents over 22 x 92 = 20.24, and the 10 contracts sold at 50 cents over 60 x 90 = 54
  assert.deepEqual(r.check.same.bought, { n: 1, low: 1_235, mid: 1_235, high: 1_235 });
  assert.deepEqual(r.check.same.sold, { n: 1, low: 926, mid: 926, high: 926 });
  assert.deepEqual(spreadOf([1, 2, 3, 4]), { n: 4, low: 2_000, mid: 3_000, high: 4_000 });
  assert.deepEqual(spreadOf([]), { n: 0, low: 0, mid: 0, high: 0 });

  // what holders did, on the three counted tickets, each the only one on its combo: C1's sold it whole at 28 cents, for more than
  // was paid, and the combo then finished at $0; C3's sold 10 of its 40 contracts and kept the rest; C2's held
  assert.deepEqual(r.sales, { alone: 3, soldAll: 1, soldPart: 1, soldThenZero: 1, soldThenFull: 0, soldUp: 1, upPaid: 2_180, upSold: 2_800, downPaid: 0, downSold: 0, partThenZero: 1, partThenFull: 0, partShare: 25 });

  // told: the limit on C1, with how its picks did. C3's picks share a game, so no rule is run on it and it is not told
  assert.deepEqual(r.stories.map((s) => [s.kind, s.value, s.atMs]), [["limit", 0, T + 5 * MIN]]);
  assert.deepEqual(r.stories[0].picks.map((p) => p.came), [false, true]);
  assert.equal(r.stories[0].cash, c1.limit!.cash);

  // a keeper that was not reading when a ticket was bought: the ticket is left out, not followed from late
  const gap = dataOf({ readings: 3, ticks: { [A]: [[0, 40, 42]], [B]: [[0, 50, 52]] }, combos: { [C1]: LEGS }, trades: { [C1]: [buy(T + 30_000, 2_200, 1_000)] }, settled: { [C1]: [0, T + 400 * MIN] }, starts: { [A]: T - 400 * MIN, [B]: T - 400 * MIN } });
  gap.readings[1] = T + 5 * MIN;
  gap.readings[2] = T + 6 * MIN;
  assert.deepEqual(replayCombos(gap).tickets, { all: 1, before: 0, trips: 0, unnamed: 0, futures: 0, open: 0, unread: 1, unsettled: 0, counted: 0, followed: 0 });
  // a ticket that leaves the fraction of a contract behind is sold whole; a second ticket on the combo and the tape cannot say whose sale it was
  const frac = (extra: ComboFill[]) => replayCombos(dataOf({ readings: 400, ticks: { [A]: [[0, 40, 42]], [B]: [[0, 50, 52]] }, combos: { [C1]: LEGS }, trades: { [C1]: [buy(T + 30_000, 2_200, 22_370), sell(T + 20 * MIN, 1_500, 22_300), ...extra] }, settled: { [C1]: [PAYOUT, T + 90 * MIN] }, starts: { [A]: T, [B]: T } })).sales;
  assert.deepEqual([frac([]).alone, frac([]).soldAll, frac([]).soldUp, frac([]).downPaid, frac([]).downSold, frac([]).soldThenFull], [1, 1, 0, 2_200, 1_500, 1]);
  assert.deepEqual([frac([buy(T + 40 * MIN, 2_200, 100)]).alone, frac([buy(T + 40 * MIN, 2_200, 100)]).soldAll], [0, 0]);
  // a loser that was worth double what it cost on the way: 10 cents paid, 25 cents quoted, then nothing
  const twice = dataOf({ readings: 400, ticks: { [A]: [[0, 20, 22], [3, 50, 52]], [B]: [[0, 50, 52]] }, combos: { [C1]: LEGS }, trades: { [C1]: [buy(T + 30_000, 1_100, 1_000)] }, settled: { [C1]: [0, T + 90 * MIN] }, starts: { [A]: T, [B]: T } });
  const tw = replayCombos(twice).apart;
  assert.deepEqual([tw.n, tw.zero, tw.zeroAhead, tw.zeroDouble, tw.back, tw.backShut, tw.bothNothing], [1, 1, 1, 1, 1, 0, 0]);
  // the share of the product taken as the quote: at half, no quote returns that stake
  const less = replayCombos(twice, { sharePercent: 50 });
  assert.equal(less.sharePercent, 50);
  assert.equal(less.apart.back, 0);
});

test("a keeper that was not always running: what is counted, what is followed without a break, and the hours it ran", () => {
  assert.deepEqual(unbrokenTo([0, MIN, 2 * MIN, 2 * MIN + COMBO_BREAK_MS + 1, 3 * MIN + COMBO_BREAK_MS + 1, 20 * MIN + 2 * COMBO_BREAK_MS]), [2, 2, 2, 4, 4, 5]);
  assert.deepEqual(unbrokenTo([0, COMBO_BREAK_MS]), [1, 1], "a wait of exactly the limit is not a break");
  assert.deepEqual(unbrokenTo([]), []);

  // readings a minute apart for 100 minutes, nothing for three hours, then 400 minutes more
  const OFF = 180 * MIN;
  const starts = { [A]: T + 20 * MIN, [B]: T + 30 * MIN, [D]: T + 20 * MIN };
  const make = (trades: Record<string, ComboFill[]>, ticks: Record<string, Array<[number, number, number]>> = { [A]: [[0, 40, 42]], [B]: [[0, 50, 52]], [D]: [[0, 30, 33]] }): ComboData => {
    const data = dataOf({
      readings: 500,
      ticks,
      combos: { [C1]: LEGS, [C2]: [{ symbol: B, sell: false }, { symbol: D, sell: true }], [C3]: LEGS },
      trades,
      settled: { [C1]: [0, T + 150 * MIN], [C2]: [PAYOUT, T + 160 * MIN], [C3]: [0, T + 400 * MIN] },
      starts,
    });
    for (let i = 100; i < data.readings.length; i += 1) data.readings[i] += OFF;
    return data;
  };
  // C1 bought in the tenth minute: the keeper ran on for ninety minutes, then stopped while its games were on
  // C2 bought in the last minute before the keeper stopped: on the record only because its combo outlived the break
  // C3 bought once the keeper was back
  const broken = make({ [C1]: [buy(T + 10 * MIN + 1, 2_200, 1_000), sell(T + 120 * MIN, 3_000, 1_000)], [C2]: [buy(T + 98 * MIN + 30_000, 3_700, 1_000)], [C3]: [buy(T + 101 * MIN + OFF + 1, 2_200, 1_000)] });
  const r = replayCombos(broken);
  assert.deepEqual([r.stretches, r.onMs, r.longestGapMs], [2, 498 * MIN, OFF + MIN]);
  // C1 is counted for how it settled, which the settlement feed gives whatever the keeper missed; C2 is not counted; C3's games had
  // started hours before it was bought, and it is counted and followed
  assert.deepEqual(r.tickets, { all: 3, before: 0, trips: 0, unnamed: 0, futures: 0, open: 0, unread: 1, unsettled: 0, counted: 2, followed: 1 });
  assert.deepEqual([r.all.n, r.all.zero, r.apartAll.n], [2, 2, 2]);
  // the rules run only on the one followed without a break
  assert.equal(r.apart.n, 1);
  assert.equal(r.bands["2"].n, 1);
  // C1's holder sold it while the keeper was off (the exchange gave the trade when it came back): the ticket crossed a break, so it
  // is not among those the holders' sales are counted on
  assert.deepEqual([r.sales.alone, r.sales.soldAll], [1, 0]);

  // across the break C1's quote had tripled. Followed from late, stake back would be taken at the first reading after the break,
  // at that better price. It is left out instead: no rule is run on it.
  const jumped = make({ [C1]: [buy(T + 10 * MIN + 1, 2_200, 1_000)] }, { [A]: [[0, 40, 42], [100, 90, 92]], [B]: [[0, 50, 52], [100, 80, 82]], [D]: [[0, 30, 33]] });
  const j = replayCombos(jumped);
  assert.deepEqual([j.tickets.counted, j.tickets.followed, j.apartAll.n, j.apart.n, j.apart.back], [1, 0, 1, 0, 0]);

  // the same ticket with the keeper running throughout is followed, and stake back is reached at the reading the quote rose
  const whole = make({ [C1]: [buy(T + 10 * MIN + 1, 2_200, 1_000)] }, { [A]: [[0, 40, 42], [100, 90, 92]], [B]: [[0, 50, 52], [100, 80, 82]], [D]: [[0, 30, 33]] });
  for (let i = 100; i < whole.readings.length; i += 1) whole.readings[i] -= OFF;
  const w = replayCombos(whole);
  assert.deepEqual([w.stretches, w.tickets.followed, w.apart.n, w.apart.back], [1, 1, 1, 1]);

  // the page says so: the hours kept, the tickets followed, and that the others are left out of the rules
  const html = renderCombosHtml(r, { nav: "" });
  assert.ok(html.includes("kept for <b>8.3 of the 11.3 hours</b>, in 2 stretches"), "the hours kept, on the strip");
  assert.ok(html.includes("<b>The hours this record missed.</b>") && html.includes("The keeper ran for <b>8.3</b> of them, in 2 stretches; the longest time it was off was 3 h 1 min."));
  assert.ok(html.includes("<b>1 of the 2</b> counted"));
  assert.ok(html.includes("<p>1 tickets, each followed without a break from its purchase to 5 hours after its last game started. The 1 other tickets of this kind crossed a break and are left out"));
  assert.ok(html.includes("So this is not every ticket of the week"));
  assert.ok(!html.includes("—") && !html.includes("undefined") && !html.includes("NaN"));
  // a record with no break says none of it
  const clean = renderCombosHtml(w, { nav: "" });
  assert.ok(!clean.includes("The hours this record missed") && !clean.includes("crossed a break") && clean.includes("about a minute apart"));
});

test("the keeper's directory read back and replayed, the record as a file, and the page", async () => {
  const dir = mkdtempSync(join(tmpdir(), "combos-page-"));
  const put = (name: keyof typeof COMBO_FILES, rows: unknown[]) => writeFileSync(join(dir, COMBO_FILES[name]), rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
  const reading = (i: number, q: Record<string, [number | null, number | null, number | null]>) => ({ t: T + i * MIN, q });
  put("combos", [{ s: C1, open: T, at: T, picks: [[A, "B"], [B, "B"]] }, { s: C3, open: T, at: T, picks: [[A, "B"], [A2, "B"]] }]);
  put("trades", [
    { s: C1, d: "1", t: T + 90_000, p: 0.2, q: 100, sell: false },
    { s: C1, d: "1", t: T + 90_000, p: 0.2, q: 100, sell: false },
    { s: C3, d: "2", t: T + 90_500, p: 0.38, q: 50, sell: false },
    { s: C1, d: "3", t: T + 4 * MIN, p: 0.29, q: 100, sell: true },
  ]);
  put("ticks", [
    reading(0, { [A]: [0.4, 0.42, 0.41], [B]: [0.5, 0.52, null], [A2]: [0.9, 0.92, null] }),
    reading(1, { [A]: [0.4, 0.43, 0.41] }),
    reading(2, { [A]: [0.4, 0.42, 0.41] }),
    reading(3, { [A]: [0.56, 0.58, 0.57] }),
    reading(4, { [A]: [null, null, 0.57] }),
    reading(5, { [A]: [0.2, 0.22, 0.2] }),
    // a line out of order is passed over
    reading(4, { [A]: [0.99, 0.99, 0.99] }),
    // the record runs on past five hours after the later game's start
    ...Array.from({ length: 440 }, (_, i) => reading(6 + i, { [B]: [0.5, 0.52 + (i % 2) / 100, null] })),
  ]);
  put("settle", [{ i: A, v: 0, t: T + 200 * MIN }, { i: C1, v: 0, t: T + 200 * MIN + 3 }, { i: C3, v: 0, t: T + 200 * MIN + 3 }, { i: C1, v: 1, t: T + 300 * MIN }]);
  put("picks", [
    { i: A, name: "Magic vs Celtics ; Jayson Tatum Total Points 35+ ; 261116", event: "NBA-00001-261116-M", league: "NBA", start: T + 60 * MIN, market: "Player Prop", kind: "Total Points" },
    { i: B, name: "Los Angeles Chargers vs Baltimore Ravens ; Keaton Mitchell Total Receptions 3+ ; M&T Bank Stadium ; 261117", event: "NFL-00001-261116-M", league: "NFL", start: T + 135 * MIN, market: "Player Prop", kind: "Total Receptions" },
    { i: A2, name: "Magic vs Celtics ; Franz Wagner Total Points 5+ ; 261116", event: "NBA-00001-261116-M", league: "NBA", start: T + 60 * MIN, market: "Player Prop", kind: "Total Points" },
  ]);
  const data = await readComboData(dir);
  assert.equal(data.readings.length, 446);
  assert.deepEqual(data.ticks.get(A), { at: [0, 1, 2, 3, 4, 5], bid: [4_000, 4_000, 4_000, 5_600, 0, 2_000], ask: [4_200, 4_300, 4_200, 5_800, 0, 2_200] });
  assert.deepEqual(data.trades.get(C1), [buy(T + 90_000, 2_000, 10_000), sell(T + 4 * MIN, 2_900, 10_000)], "a trade written twice is read once");
  assert.deepEqual(data.settled.get(C1), { value: 0, atMs: T + 200 * MIN + 3 }, "a contract settles once: the first line stands");
  assert.equal(data.names.get(B)?.name, "Keaton Mitchell Total Receptions 3+ (Los Angeles Chargers vs Baltimore Ravens)");

  const r = replayCombos(data, { builtAt: "2026-11-17T09:00:00.000Z" });
  assert.deepEqual([r.tickets.counted, r.all.zero, r.same.n, r.apart.n, r.apart.back, r.apart.limit], [2, 2, 1, 1, 1, 1]);
  assert.deepEqual([r.sales.alone, r.sales.soldAll, r.sales.soldUp], [2, 1, 1]);

  const path = join(dir, "record.json");
  writeFileSync(path, JSON.stringify(r));
  assert.deepEqual(loadComboRecord(path), r);
  writeFileSync(join(dir, "old.json"), JSON.stringify({ ...r, v: COMBO_REPLAY_VERSION + 1 }));
  assert.equal(loadComboRecord(join(dir, "old.json")), null, "a record of another version is not read");
  assert.equal(loadComboRecord(join(dir, "none.json")), null);
  writeFileSync(join(dir, "bad.json"), "{");
  assert.equal(loadComboRecord(join(dir, "bad.json")), null);

  const html = renderCombosHtml(r, { nav: "<nav>NAV</nav>" });
  assert.ok(html.includes("<nav>NAV</nav><h1>Lock in on combos, replayed on real tickets</h1>"));
  assert.ok(html.includes("Tickets counted <b>2</b>") && html.includes("Finished at $0 <b>100%</b>"));
  // the stake back story: 100 contracts at 20 cents, $21.12 with the fee, the stake back at 28 cents
  assert.ok(html.includes("100 contracts of a 2-pick combo at 20¢. That is <b>$21.12</b> with the fee."), "the ticket told");
  assert.ok(html.includes("Stake back sells 79.46 contracts there: <b>$21.12</b> back in cash, 20.54 contracts still riding for $20.54."));
  assert.ok(html.includes("Jayson Tatum Total Points 35+ (Magic vs Celtics) <b class=\"bad\">missed</b>"));
  assert.ok(html.includes("Held to the end with nothing set: <b class=\"bad\">$0.00</b>. With the rule: <b class=\"ok\">$21.12</b>."));
  assert.ok(html.includes("Every pick in a different game") && html.includes("Picks that share a game"));
  assert.ok(html.includes("The rules are replayed on these tickets.") && html.includes("The rules are not replayed on these tickets."));
  assert.ok(html.includes("<h2>4 · The two rules, on tickets whose picks are all in different games</h2>\n<p>1 tickets."));
  assert.ok(!html.includes("—") && !html.includes("undefined") && !html.includes("NaN"), "no em dash, nothing unfilled");
  // with no record shipped the page says how one is made
  const none = renderCombosHtml(null, { nav: "" });
  assert.ok(none.includes("No record is shipped yet") && none.includes("sportsCombosRecord.ts") && !none.includes("—"));

  // on the service: the company's own page beside the others, shut to a reader's key, and the record's last reading on the health line
  const INTERNAL = "internal-key-0123456789";
  const READER = "reader-key-0123456789";
  const make = (comboRecordPath: string | null) => new SportsCollector({ dataDir: join(dir, "data"), log: () => {}, readGames: async () => [], tape: { seedDir: null }, audienceKeys: { internal: INTERNAL, prospect: READER }, dkexRecordPath: null, comboRecordPath });
  const get = (c: SportsCollector, at: string): { status: number; body: string } => {
    const out = { status: 0, body: "" };
    const res = { writeHead: (status: number) => ((out.status = status), res), end: (body: string) => (out.body = body) } as unknown as ServerResponse;
    assert.ok(c.audience({} as IncomingMessage, res, new URL(at, "http://localhost")), at);
    return out;
  };
  const collector = make(path);
  const page = get(collector, `/lockin/combos?k=${INTERNAL}`);
  assert.equal(page.status, 200);
  assert.ok(page.body.includes(`<a href="/lockin/engine?k=${INTERNAL}">Standing engine</a> · <b>Combos</b> · <a href="/lockin/brief?k=${INTERNAL}">Meeting brief</a>`));
  assert.ok(page.body.includes("Tickets counted <b>2</b>"));
  assert.ok(get(collector, `/lockin/engine?k=${INTERNAL}`).body.includes(`<a href="/lockin/combos?k=${INTERNAL}">Combos</a>`), "linked from the other internal pages");
  assert.equal(get(collector, `/prospect/combos?k=${READER}`).status, 404, "a reader's key does not open it");
  assert.equal(get(collector, `/lockin/combos?k=${READER}`).status, 404);
  assert.ok(!get(collector, `/prospect?k=${READER}`).body.toLowerCase().includes("combos?"), "and the reader's page does not link to it");
  assert.equal((collector.health() as { combosThrough?: string }).combosThrough, new Date(r.toMs).toISOString());
  const bare = make(null);
  assert.ok(get(bare, `/lockin/combos?k=${INTERNAL}`).body.includes("No record is shipped yet"));
  assert.equal((bare.health() as { combosThrough?: string | null }).combosThrough, null);
});

test("the record shipped with the code, when there is one: read by the service, of this version, with tickets counted", () => {
  const shipped = loadComboRecord();
  if (!shipped) return;
  assert.equal(shipped.v, COMBO_REPLAY_VERSION);
  assert.ok(shipped.tickets.counted > 0 && shipped.all.n === shipped.tickets.counted);
  assert.equal(shipped.all.zero + shipped.all.full + shipped.all.part, shipped.all.n);
  assert.equal(shipped.apartAll.n + shipped.same.n, shipped.all.n);
  assert.ok(shipped.apart.n <= shipped.apartAll.n && shipped.tickets.followed <= shipped.tickets.counted);
  assert.ok(shipped.onMs <= shipped.toMs - shipped.fromMs && shipped.stretches >= 1);
  assert.equal(Object.values(shipped.bands).reduce((n, b) => n + b.n, 0), shipped.apart.n);
  assert.ok(shipped.apart.n > 0, "tickets the rules are replayed on");
  const html = renderCombosHtml(shipped, { nav: "" });
  assert.ok(!html.includes("—") && !html.includes("undefined") && !html.includes("NaN"));
});
