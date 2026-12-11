/**
 * SPORTS VENUES, THE COMBOS KEEPER KEPT FOR WEEKS: the keeper of Crypto.com's combo record on a
 * small machine that is always up, and the service that runs it.
 *
 * The keeper: a file a day, a day that is over compressed where it lies, a start that reads
 * back the last days and writes nothing twice, combos let go of once they are gone from the
 * exchange's list, the oldest days removed when the directory is over its budget, and the
 * whole of it read back as the replay reads a record.
 *
 * The keeper run: its status after every reading and sweep, and a stop when it holds more memory
 * than it is allowed, so the host starts it again from its files.
 *
 * The service: whether the record is being kept on the health line, and the record's files sent
 * only to a caller holding the key.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

import { COMBOS_FILE_NAME, COMBOS_KEY_MIN, ComboKeeper, comboKeeperServiceConfig, comboRecordRoute, keeping, type ComboKeeperSettings } from "../src/sportsVenues/combosKeeper";
import { COMBO_DAY_FILE, ComboRecorder, comboDayOf, comboRecordFiles, comboRecordSize, compressClosedDays, readComboData, settleCursorAt, trimComboRecord } from "../src/sportsVenues/combosRecord";

const API_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const A = "NX.F.OPT.NBA-00001-261116-M.O.1.2.20270731";
const B = "NX.F.OPT.NFL-00001-261116-M.O.1.129.20270301";
const D = "NX.F.OPT.NHL-00003-261116-M.O.1.7.20270731";
const C1 = "NX.F.OPT.COMBOS-20261116.O.1.44000001";
const C2 = "NX.F.OPT.COMBOS-20261116.O.1.44000002";

const listed = (symbol: string, picks: Array<[string, "BUY" | "SELL"]>) => ({
  symbol,
  inst_type: "EVENT_COMBO",
  tradable: true,
  event_details: { metaData: { COMBO_LIST: JSON.stringify(picks.map(([s, side]) => ({ symbol: s, side }))) }, attributes: { OPEN_TIME: "20261116-22:23:35.368" } },
});

/** The exchange as the keeper reads it: what is open, each combo's tape, each contract's ticker, the feed of settlements. */
class FakeExchange {
  combos: unknown[] = [];
  trades = new Map<string, Array<{ d: string; t: number; q: string; p: string; s: "buy" | "sell" }>>();
  tickers = new Map<string, Record<string, unknown>>();
  settled: Array<{ i: string; v: string; t: number }> = [];
  calls: string[] = [];

  fetch: typeof fetch = async (input) => {
    const url = new URL(String(input));
    const q = url.searchParams;
    this.calls.push(`${url.pathname.split("/").pop()}?${q.toString()}`);
    const ok = (data: unknown[], next: string | null = null) => new Response(JSON.stringify({ code: 0, result: { data, next_cursor: next } }), { status: 200 });
    const bad = (message: string) => new Response(JSON.stringify({ code: 40004, message }), { status: 400 });
    if (url.pathname.endsWith("/get-instruments") && q.get("inst_type") === "EVENT_COMBO") return ok(this.combos);
    if (url.pathname.endsWith("/get-instruments")) return bad("Invalid event_symbol");
    if (url.pathname.endsWith("/get-tickers")) return ok((q.get("instrument_names") ?? "").split(",").flatMap((n) => (this.tickers.has(n) ? [{ i: n, ...this.tickers.get(n) }] : [])));
    if (url.pathname.endsWith("/get-trades")) {
      const rows = this.trades.get(q.get("instrument_name") ?? "");
      return rows ? ok([...rows].sort((a, b) => b.t - a.t).map((r) => ({ ...r, i: q.get("instrument_name") }))) : bad("Invalid instrument_name");
    }
    if (url.pathname.endsWith("/get-expired-settlement-price")) {
      const after = Number(Buffer.from(q.get("cursor") ?? "", "base64").toString()) / 1e6;
      const rows = this.settled.filter((r) => r.t > after);
      return ok(rows, rows.length ? settleCursorAt(rows[rows.length - 1].t) : null);
    }
    return new Response("not found", { status: 404 });
  };
}

const linesOf = (path: string): Array<Record<string, unknown>> =>
  (path.endsWith(".gz") ? gunzipSync(readFileSync(path)).toString("utf8") : readFileSync(path, "utf8")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);

test("a file a day: written under the day it is, a day that is over compressed where it lies, and a start that reads both back and writes nothing twice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "combos-daily-"));
  const ex = new FakeExchange();
  let now = Date.parse("2026-11-22T23:58:00Z");
  ex.combos = [listed(C1, [[A, "BUY"], [B, "BUY"]])];
  ex.trades.set(C1, [{ d: "t1", t: now - 60_000, q: "100.00", p: "0.200", s: "buy" }]);
  ex.tickers.set(C1, { w: "100", a: "0.200" });
  ex.tickers.set(A, { b: "0.40", k: "0.42", a: "0.41" });
  ex.tickers.set(B, { b: "0.50", k: "0.52", a: null });
  const make = () => new ComboRecorder({ dir, fetchImpl: ex.fetch, host: "https://cdc.test", now: () => now, daily: true });
  const rec = make();
  await rec.load();
  await rec.sweep();
  await rec.tick();
  assert.deepEqual(readdirSync(dir).sort(), ["combos-2026-11-22.jsonl", "state.json", "tapes.json", "ticks-2026-11-22.jsonl", "trades-2026-11-22.jsonl"].sort().filter((n) => n !== "state.json" || existsSync(join(dir, "state.json"))));
  assert.equal(comboDayOf(now), "2026-11-22");

  // past midnight: a second combo, a trade on the first, a price that moved. All of it goes to the new day's files.
  now = Date.parse("2026-11-23T00:01:00Z");
  ex.combos.push(listed(C2, [[A, "BUY"], [D, "SELL"]]));
  ex.trades.set(C2, []);
  ex.trades.get(C1)!.push({ d: "t2", t: now - 5_000, q: "50.00", p: "0.250", s: "sell" });
  ex.tickers.set(C1, { w: "150", a: "0.250" });
  ex.tickers.set(C2, { w: "0", a: null });
  ex.tickers.set(A, { b: "0.45", k: "0.47", a: "0.46" });
  ex.tickers.set(D, { b: "0.30", k: "0.33", a: null });
  await rec.sweep();
  await rec.tick();
  assert.deepEqual(linesOf(join(dir, "combos-2026-11-23.jsonl")).map((r) => r.s), [C2]);
  assert.deepEqual(linesOf(join(dir, "trades-2026-11-23.jsonl")).map((r) => r.d), ["t2"]);
  assert.deepEqual(linesOf(join(dir, "trades-2026-11-22.jsonl")).map((r) => r.d), ["t1"], "the day that is over is not written to again");
  assert.deepEqual(Object.keys(linesOf(join(dir, "ticks-2026-11-23.jsonl"))[0].q as object).sort(), [A, D].sort(), "only what changed");

  // the day that is over is compressed where it lies; the day it is stays as it is
  assert.deepEqual(await compressClosedDays(dir, now), ["combos-2026-11-22.jsonl", "ticks-2026-11-22.jsonl", "trades-2026-11-22.jsonl"]);
  assert.ok(existsSync(join(dir, "trades-2026-11-22.jsonl.gz")) && !existsSync(join(dir, "trades-2026-11-22.jsonl")));
  assert.ok(existsSync(join(dir, "trades-2026-11-23.jsonl")) && !existsSync(join(dir, "trades-2026-11-23.jsonl.gz")));
  assert.deepEqual(linesOf(join(dir, "trades-2026-11-22.jsonl.gz")).map((r) => r.d), ["t1"]);
  assert.deepEqual(await compressClosedDays(dir, now), [], "nothing left to compress");
  // a stop between the compressed file being whole and the plain one being removed: the plain one goes, the compressed one stands
  writeFileSync(join(dir, "settle-2026-11-21.jsonl"), '{"i":"x","v":0,"t":1}\n{"i":"cut');
  writeFileSync(join(dir, "settle-2026-11-21.jsonl.gz"), gzipSync('{"i":"x","v":0,"t":1}\n{"i":"y","v":1,"t":2}\n'));
  assert.deepEqual(comboRecordFiles(dir, "settle"), [join(dir, "settle-2026-11-21.jsonl.gz")]);
  assert.deepEqual(await compressClosedDays(dir, now), ["settle-2026-11-21.jsonl"]);
  assert.ok(!existsSync(join(dir, "settle-2026-11-21.jsonl")));
  assert.equal(linesOf(join(dir, "settle-2026-11-21.jsonl.gz")).length, 2);
  assert.deepEqual(comboRecordFiles(dir, "trades"), [join(dir, "trades-2026-11-22.jsonl.gz"), join(dir, "trades-2026-11-23.jsonl")], "oldest first");
  assert.deepEqual(comboRecordFiles(dir, "trades", "2026-11-23"), [join(dir, "trades-2026-11-23.jsonl")]);
  assert.ok(COMBO_DAY_FILE.test("ticks-2026-11-22.jsonl.gz") && !COMBO_DAY_FILE.test("ticks.jsonl") && !COMBO_DAY_FILE.test("keeper.json"));

  // a start after a stop reads the compressed day and the plain one, and writes nothing twice
  const before = ex.calls.length;
  const again = make();
  await again.load();
  assert.deepEqual(again.held(), { combos: 2, trades: 2, picks: 3 });
  await again.sweep();
  await again.tick();
  assert.deepEqual(linesOf(join(dir, "combos-2026-11-23.jsonl")).map((r) => r.s), [C2]);
  assert.deepEqual(linesOf(join(dir, "trades-2026-11-23.jsonl")).map((r) => r.d), ["t2"]);
  assert.equal(linesOf(join(dir, "ticks-2026-11-23.jsonl")).length, 1, "no price moved: no line");
  assert.ok(ex.calls.length > before);

  // read back as the replay reads a record: both days, compressed or not
  const data = await readComboData(dir);
  assert.deepEqual([...data.combos.keys()], [C1, C2]);
  assert.deepEqual(data.trades.get(C1)?.map((f) => [f.price, f.qty, f.sell]), [[2_000, 10_000, false], [2_500, 5_000, true]]);
  assert.deepEqual(data.readings, [Date.parse("2026-11-22T23:58:00Z"), Date.parse("2026-11-23T00:01:00Z")]);
  assert.deepEqual(data.ticks.get(A), { at: [0, 1], bid: [4_000, 4_500], ask: [4_200, 4_700] });

  // a start four days on reads back only the last two days: the combos are not held, and being open still they are written again.
  // The reader takes each once.
  now = Date.parse("2026-11-27T12:00:00Z");
  const later = make();
  await later.load();
  assert.deepEqual(later.held(), { combos: 0, trades: 0, picks: 0 });
  await later.sweep();
  assert.deepEqual(linesOf(join(dir, "combos-2026-11-27.jsonl")).map((r) => r.s), [C1, C2]);
  assert.deepEqual(linesOf(join(dir, "trades-2026-11-27.jsonl")).map((r) => r.d).sort(), ["t1", "t2"]);
  const twice = await readComboData(dir);
  assert.deepEqual([...twice.combos.keys()], [C1, C2]);
  assert.equal(twice.trades.get(C1)?.length, 2, "a trade written twice is read once");
});

test("the keeper holds only what is open: a combo gone from the list for three sweeps is let go of with its tape, and so is the last price of a pick no open combo has", async () => {
  const dir = mkdtempSync(join(tmpdir(), "combos-forget-"));
  const ex = new FakeExchange();
  const now = Date.parse("2026-11-22T20:00:00Z");
  ex.combos = [listed(C1, [[A, "BUY"], [B, "BUY"]]), listed(C2, [[A, "BUY"], [D, "SELL"]])];
  ex.trades.set(C1, [{ d: "t1", t: now - 60_000, q: "100.00", p: "0.200", s: "buy" }]);
  ex.trades.set(C2, [{ d: "t2", t: now - 50_000, q: "10.00", p: "0.300", s: "buy" }]);
  ex.tickers.set(C1, { w: "100", a: "0.200" });
  ex.tickers.set(C2, { w: "10", a: "0.300" });
  for (const p of [A, B, D]) ex.tickers.set(p, { b: "0.40", k: "0.42", a: null });
  const rec = new ComboRecorder({ dir, fetchImpl: ex.fetch, host: "https://cdc.test", now: () => now, daily: true });
  await rec.load();
  assert.equal((await rec.sweep()).forgotten, 0);
  await rec.tick();
  assert.deepEqual(rec.held(), { combos: 2, trades: 2, picks: 3 });

  // C1 settles: gone from the list, its tape no longer given
  ex.combos = [ex.combos[1]];
  ex.trades.delete(C1);
  ex.tickers.delete(C1);
  ex.settled.push({ i: C1, v: "0.000", t: now - 1_000 });
  assert.equal((await rec.sweep()).forgotten, 0, "gone once: a page of the list may have been read as it moved");
  assert.equal((await rec.sweep()).forgotten, 0);
  assert.equal(rec.held().combos, 2);
  const third = await rec.sweep();
  assert.equal(third.forgotten, 1);
  // B was a pick of C1 only: its last price is let go of too. A and D are still picks of an open combo.
  assert.deepEqual(rec.held(), { combos: 1, trades: 1, picks: 2 });
  assert.equal((await rec.sweep()).forgotten, 0);
  // nothing was written twice along the way, and the settlement was
  assert.deepEqual(linesOf(join(dir, "combos-2026-11-22.jsonl")).map((r) => r.s), [C1, C2]);
  assert.deepEqual(linesOf(join(dir, "trades-2026-11-22.jsonl")).map((r) => r.d).sort(), ["t1", "t2"]);
  assert.deepEqual(linesOf(join(dir, "settle-2026-11-22.jsonl")).map((r) => r.i), [C1]);

  // a combo back on the list within the three sweeps is not let go of
  const flick = new ComboRecorder({ dir: mkdtempSync(join(tmpdir(), "combos-flick-")), fetchImpl: ex.fetch, host: "https://cdc.test", now: () => now, daily: true });
  const both = [listed(C1, [[A, "BUY"], [B, "BUY"]]), listed(C2, [[A, "BUY"], [D, "SELL"]])];
  ex.trades.set(C1, []);
  ex.combos = both;
  await flick.sweep();
  ex.combos = [both[1]];
  await flick.sweep();
  await flick.sweep();
  ex.combos = both;
  await flick.sweep();
  ex.combos = [both[1]];
  assert.equal((await flick.sweep()).forgotten, 0);
  assert.equal((await flick.sweep()).forgotten, 0);
  assert.equal((await flick.sweep()).forgotten, 1);
});

test("a start on a busy day: the tapes read over several sweeps, the ones that traded since they were read first, and a start after a stop does not read them again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "combos-tapes-"));
  const ex = new FakeExchange();
  const now = Date.parse("2026-11-22T20:00:00Z");
  const symbols = Array.from({ length: 5 }, (_, i) => `NX.F.OPT.COMBOS-20261116.O.1.4400001${i}`);
  ex.combos = symbols.map((s) => listed(s, [[A, "BUY"], [B, "BUY"]]));
  symbols.forEach((s, i) => {
    ex.trades.set(s, [{ d: `t${i}`, t: now - 60_000, q: "100.00", p: "0.200", s: "buy" }]);
    ex.tickers.set(s, { w: "100", a: "0.200" });
  });
  ex.settled.push({ i: "NX.F.OPT.COMBOS-20261115.O.1.43000001", v: "0", t: now - 30_000 });
  const tapesRead = (): string[] => ex.calls.filter((c) => c.startsWith("get-trades?")).map((c) => new URLSearchParams(c.slice("get-trades?".length)).get("instrument_name") ?? "");
  const make = () => new ComboRecorder({ dir, fetchImpl: ex.fetch, host: "https://cdc.test", now: () => now, daily: true, concurrency: 1, tapesPerSweep: 2 });
  const rec = make();
  await rec.load();

  // two tapes a sweep, and the settlement feed read all the same
  const first = await rec.sweep();
  assert.deepEqual([first.tradesRead, first.trades, first.tapesLeft, first.settled], [2, 2, 3, 1]);
  assert.deepEqual(tapesRead(), symbols.slice(0, 2));
  // a combo read in the first sweep trades again: its tape is read before the ones still waiting
  ex.trades.get(symbols[0])!.push({ d: "t0b", t: now - 1_000, q: "10.00", p: "0.300", s: "sell" });
  ex.tickers.set(symbols[0], { w: "110", a: "0.300" });
  ex.calls = [];
  const second = await rec.sweep();
  assert.deepEqual([second.tradesRead, second.trades, second.tapesLeft], [2, 2, 2]);
  assert.deepEqual(tapesRead(), [symbols[0], symbols[2]]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, "tapes.json"), "utf8")) as object).sort(), symbols.slice(0, 3));
  assert.ok(!existsSync(join(dir, "tapes.json.part")));

  // stopped and started again: the three tapes read are not read again, the two waiting are
  ex.calls = [];
  const again = make();
  await again.load();
  const third = await again.sweep();
  assert.deepEqual([third.tradesRead, third.trades, third.tapesLeft, third.fresh], [2, 2, 0, 0]);
  assert.deepEqual(tapesRead(), symbols.slice(3));
  ex.calls = [];
  const fourth = await again.sweep();
  assert.deepEqual([fourth.tradesRead, fourth.trades, fourth.tapesLeft], [0, 0, 0]);
  assert.deepEqual(tapesRead(), []);
  assert.deepEqual(linesOf(join(dir, "trades-2026-11-22.jsonl")).map((r) => r.d).sort(), ["t0", "t0b", "t1", "t2", "t3", "t4"], "every trade once");

  // a tapes file that cannot be read: the tapes are read again, and no trade is written twice
  writeFileSync(join(dir, "tapes.json"), "{cut");
  ex.calls = [];
  const fresh = make();
  await fresh.load();
  const fifth = await fresh.sweep();
  assert.deepEqual([fifth.tradesRead, fifth.trades, fifth.tapesLeft], [2, 0, 3]);
  // with no limit, the keeper as it was: every tape that moved in one sweep
  ex.calls = [];
  const whole = new ComboRecorder({ dir: mkdtempSync(join(tmpdir(), "combos-whole-")), fetchImpl: ex.fetch, host: "https://cdc.test", now: () => now });
  const all = await whole.sweep();
  assert.deepEqual([all.tradesRead, all.trades, all.tapesLeft], [5, 6, 0]);
});

test("the directory kept under its budget: whole days removed, oldest first, never the day it is or the day before", () => {
  const dir = mkdtempSync(join(tmpdir(), "combos-trim-"));
  const now = Date.parse("2026-11-25T10:00:00Z");
  const put = (name: string, bytes: number) => writeFileSync(join(dir, name), Buffer.alloc(bytes, 120));
  for (const day of ["2026-11-21", "2026-11-22", "2026-11-23"]) {
    put(`ticks-${day}.jsonl.gz`, 1_000);
    put(`trades-${day}.jsonl.gz`, 500);
  }
  put("ticks-2026-11-24.jsonl.gz", 4_000);
  put("ticks-2026-11-25.jsonl", 6_000);
  put("state.json", 40);
  put("keeper.json", 300);
  assert.deepEqual(comboRecordSize(dir), { bytes: 14_840, days: ["2026-11-21", "2026-11-22", "2026-11-23", "2026-11-24", "2026-11-25"] });
  assert.deepEqual(trimComboRecord(dir, 20_000, now), [], "under the budget: nothing removed");
  assert.deepEqual(trimComboRecord(dir, 12_000, now), ["2026-11-21", "2026-11-22"], "the two oldest days bring it under");
  assert.deepEqual(comboRecordSize(dir).days, ["2026-11-23", "2026-11-24", "2026-11-25"]);
  // a budget the last two days alone are over: the day it is and the day before are kept all the same
  assert.deepEqual(trimComboRecord(dir, 1_000, now), ["2026-11-23"]);
  assert.deepEqual(readdirSync(dir).sort(), ["keeper.json", "state.json", "ticks-2026-11-24.jsonl.gz", "ticks-2026-11-25.jsonl"]);
  assert.deepEqual(comboRecordSize(join(dir, "none")), { bytes: 0, days: [] });
});

// ---------------------------------------------------------------------------
// the keeper run, and the service
// ---------------------------------------------------------------------------

const KEY = "combos-key-0123456789-abcdef";

test("the keeper run: its status after every reading and sweep, written beside the record, and a stop when it holds more memory than it is allowed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "combos-run-"));
  const ex = new FakeExchange();
  let now = Date.parse("2026-11-22T20:00:00Z");
  ex.combos = [listed(C1, [[A, "BUY"], [B, "BUY"]])];
  ex.trades.set(C1, [{ d: "t1", t: now - 60_000, q: "100.00", p: "0.200", s: "buy" }]);
  ex.tickers.set(C1, { w: "100", a: "0.200" });
  ex.tickers.set(A, { b: "0.40", k: "0.42", a: null });
  ex.tickers.set(B, { b: "0.50", k: "0.52", a: null });
  const settings: ComboKeeperSettings = { dir, tickSec: 60, restSec: 30, concurrency: 4, daily: true, budgetMb: 0, maxRssMb: 300, hours: 0 };
  let rss = 120 * 1_048_576;
  const exits: number[] = [];
  const logs: string[] = [];
  const keeper = new ComboKeeper(settings, {
    recorder: new ComboRecorder({ dir, fetchImpl: ex.fetch, host: "https://cdc.test", now: () => now, daily: true }),
    memory: () => ({ rss, heapUsed: 60 * 1_048_576 }),
    exit: (code) => exits.push(code),
    log: (l) => logs.push(l),
    now: () => now,
  });
  assert.deepEqual([keeper.status().ticks, keeper.status().lastTick, keeping(keeper.status(), now)], [0, null, "starting"]);
  assert.equal(keeping(keeper.status(), now + 6 * 60_000), "not keeping", "five minutes with no reading");

  await keeper.sweepOnce();
  await keeper.tickOnce();
  const s = keeper.status();
  assert.deepEqual([s.sweeps, s.ticks, s.sweepErrors, s.tickErrors, s.rssMb, s.heapMb], [1, 1, 0, 0, 120, 60]);
  assert.deepEqual(s.held, { combos: 1, trades: 1, picks: 2 });
  assert.deepEqual([s.lastSweep?.listed, s.lastSweep?.fresh, s.lastSweep?.trades, s.lastSweep?.forgotten], [1, 1, 1, 0]);
  assert.deepEqual(s.lastTick, { at: "2026-11-22T20:00:00.000Z", picks: 2, changed: 2, failed: 0 });
  assert.equal(keeping(s, now + 60_000), "keeping");
  assert.equal(keeping(s, now + 5 * 60_000 + 1), "not keeping", "a wait the replay would take as a break");
  // the same status lies beside the record
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "keeper.json"), "utf8")), JSON.parse(JSON.stringify(s)));
  assert.ok(!existsSync(join(dir, "keeper.json.part")));
  await keeper.tidy();
  assert.deepEqual(keeper.status().days, ["2026-11-22"]);

  // the exchange stops answering: the reading is counted as failed, and nothing stops
  const fetchWas = ex.fetch;
  ex.fetch = async () => new Response("down", { status: 503 });
  const broken = new ComboKeeper(settings, { recorder: new ComboRecorder({ dir: mkdtempSync(join(tmpdir(), "combos-down-")), fetchImpl: async () => new Response("down", { status: 503 }), host: "https://cdc.test", now: () => now, daily: true }), exit: (code) => exits.push(code), now: () => now });
  await broken.sweepOnce();
  assert.deepEqual([broken.status().sweeps, broken.status().sweepErrors], [0, 1]);
  ex.fetch = fetchWas;
  assert.deepEqual(exits, []);

  // holding more than it is allowed: it says so and stops with code 3, for the host to start it again from the files
  now += 60_000;
  rss = 301 * 1_048_576;
  await keeper.tickOnce();
  assert.deepEqual(exits, [3]);
  assert.ok(logs.some((l) => l.includes("holding 301 MB, over the 300 MB allowed")));
  // with no limit set it never stops for memory
  const free = new ComboKeeper({ ...settings, maxRssMb: 0 }, { recorder: new ComboRecorder({ dir, fetchImpl: ex.fetch, host: "https://cdc.test", now: () => now, daily: true }), memory: () => ({ rss: 9_000 * 1_048_576, heapUsed: 1 }), exit: (code) => exits.push(code), now: () => now });
  free.report();
  assert.deepEqual(exits, [3]);
});

test("the service's settings: a key too short is no key, and numbers held within what a small machine can take", () => {
  assert.deepEqual(comboKeeperServiceConfig({}), { dir: "/var/data/combos-record", key: "", tickSec: 60, restSec: 30, concurrency: 8, daily: true, budgetMb: 1_500, maxRssMb: 440, hours: 0 });
  assert.equal(comboKeeperServiceConfig({ COMBOS_KEEPER_KEY: "short" }).key, "");
  assert.equal(comboKeeperServiceConfig({ COMBOS_KEEPER_KEY: ` ${KEY} ` }).key, KEY);
  assert.ok(KEY.length >= COMBOS_KEY_MIN);
  const c = comboKeeperServiceConfig({ COMBOS_KEEPER_DIR: "/tmp/x", COMBOS_KEEPER_TICK_SEC: "5", COMBOS_KEEPER_REST_SEC: "9999", COMBOS_KEEPER_CONCURRENCY: "50", COMBOS_KEEPER_BUDGET_MB: "nonsense", COMBOS_KEEPER_MAX_RSS_MB: "250" });
  assert.deepEqual([c.dir, c.tickSec, c.restSec, c.concurrency, c.budgetMb, c.maxRssMb], ["/tmp/x", 30, 600, 12, 1_500, 250]);
  // a reading every four minutes at the slowest: the replay takes more than five as a break
  assert.equal(comboKeeperServiceConfig({ COMBOS_KEEPER_TICK_SEC: "3600" }).tickSec, 240);
});

/** One request to the record's routes, as the service hands it over. */
async function ask(opts: { dir: string; key: string }, path: string, sent: { key?: string; method?: string } = {}): Promise<{ handled: boolean; status: number; type: string; body: Buffer }> {
  const chunks: Buffer[] = [];
  let status = 0;
  let type = "";
  let done: () => void = () => undefined;
  const ended = new Promise<void>((r) => (done = r));
  const res = Object.assign(new EventEmitter(), {
    writeHead: (s: number, h: Record<string, string | number>) => {
      status = s;
      type = String(h["content-type"] ?? "");
      return res;
    },
    write: (c: Buffer) => (chunks.push(Buffer.from(c)), true),
    end: (c?: Buffer | string) => {
      if (c !== undefined) chunks.push(Buffer.from(c));
      done();
    },
    destroy: () => done(),
  });
  const req = { method: sent.method ?? "GET", headers: sent.key === undefined ? {} : { "x-combos-key": sent.key } } as unknown as IncomingMessage;
  const handled = comboRecordRoute(req, res as unknown as ServerResponse, path, { ...opts, status: () => ({ rssMb: 180 }), now: () => Date.parse("2026-11-23T01:00:00Z") });
  if (handled) await ended;
  return { handled, status, type, body: Buffer.concat(chunks) };
}

test("the record's routes: nothing without the key, the files kept and their sizes with it, one file as it lies on the disk, and no name that is not a file of the record", async () => {
  const dir = mkdtempSync(join(tmpdir(), "combos-routes-"));
  writeFileSync(join(dir, "ticks-2026-11-22.jsonl.gz"), gzipSync('{"t":1,"q":{}}\n'));
  writeFileSync(join(dir, "trades-2026-11-23.jsonl"), '{"s":"x","d":"1"}\n');
  writeFileSync(join(dir, "picks-2026-11-23.jsonl"), "");
  writeFileSync(join(dir, "state.json"), '{"settleCursor":"abc"}');
  writeFileSync(join(dir, "notes.txt"), "not of the record");
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", "ticks-2026-11-22.jsonl"), "x");
  const at = { dir, key: KEY };

  // an address that is not the record's is left to the service
  assert.equal((await ask(at, "/healthz")).handled, false);
  assert.equal((await ask(at, "/combos-records")).handled, false);
  // no key, a wrong key, a key of another length, another method: the same plain 404
  for (const bad of [{}, { key: "" }, { key: `${KEY.slice(0, -1)}x` }, { key: `${KEY}x` }, { key: KEY, method: "POST" }, { key: KEY, method: "DELETE" }]) {
    for (const path of ["/combos-record", "/combos-record/state.json"]) {
      const r = await ask(at, path, bad);
      assert.deepEqual([r.handled, r.status, r.body.toString()], [true, 404, "not found"], `${path} ${JSON.stringify(bad)}`);
    }
  }
  // with no key set, nothing opens it: not even an empty key
  assert.equal((await ask({ dir, key: "" }, "/combos-record", { key: "" })).status, 404);

  const list = await ask(at, "/combos-record", { key: KEY });
  assert.equal(list.status, 200);
  const body = JSON.parse(list.body.toString()) as { at: string; files: Array<{ name: string; bytes: number }>; keeper: unknown };
  assert.deepEqual(body.files.map((f) => f.name), ["picks-2026-11-23.jsonl", "state.json", "ticks-2026-11-22.jsonl.gz", "trades-2026-11-23.jsonl"], "the record's files, and nothing else in the directory");
  assert.equal(body.files[3].bytes, 18);
  assert.deepEqual([body.at, body.keeper], ["2026-11-23T01:00:00.000Z", { rssMb: 180 }]);
  assert.ok(!list.body.toString().includes(KEY));

  const gz = await ask(at, "/combos-record/ticks-2026-11-22.jsonl.gz", { key: KEY });
  assert.deepEqual([gz.status, gz.type, gunzipSync(gz.body).toString()], [200, "application/gzip", '{"t":1,"q":{}}\n']);
  const plain = await ask(at, "/combos-record/trades-2026-11-23.jsonl", { key: KEY });
  assert.deepEqual([plain.status, plain.body.toString()], [200, '{"s":"x","d":"1"}\n']);
  assert.equal((await ask(at, "/combos-record/state.json", { key: KEY })).body.toString(), '{"settleCursor":"abc"}');
  const empty = await ask(at, "/combos-record/picks-2026-11-23.jsonl", { key: KEY });
  assert.deepEqual([empty.status, empty.body.length], [200, 0], "a file with nothing in it yet");

  // a name that is not a file of the record, a file not there, a way out of the directory
  for (const name of ["notes.txt", "ticks-2026-11-24.jsonl", "../state.json", "sub/ticks-2026-11-22.jsonl", "..%2Fstate.json", "%2e%2e/state.json", "/etc/passwd", "ticks-2026-11-22.jsonl.gz/..", "", "state.json/"]) {
    const r = await ask(at, `/combos-record/${name}`, { key: KEY });
    assert.deepEqual([r.status, r.body.toString()], [404, "not found"], name);
  }
  for (const name of ["ticks-2026-11-22.jsonl", "ticks-2026-11-22.jsonl.gz", "combos.jsonl", "state.json", "keeper.json"]) assert.ok(COMBOS_FILE_NAME.test(name), name);
  for (const name of ["ticks-2026-11-22.jsonl.part", "ticks-2026-11-22.jsonl.gz.part", "keeper.json.part", ".env", "a/b", "ticks-2026-11-22.jsonl\n"]) assert.ok(!COMBOS_FILE_NAME.test(name), name);
});

test("the service: whether the record is being kept on the health line, the record's routes shut without the key, and no keeper started by a test or an import", async () => {
  const dir = mkdtempSync(join(tmpdir(), "combos-service-"));
  const record = join(dir, "record");
  mkdirSync(record);
  writeFileSync(join(record, "state.json"), '{"settleCursor":"abc"}');
  const script = join(dir, "service.mts");
  writeFileSync(
    script,
    `process.env.NODE_ENV = "test";
const svc = await import(process.argv[2]);
await new Promise((r) => svc.server.listen(0, "127.0.0.1", () => r()));
console.log("PORT " + svc.server.address().port);
`,
  );
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test", COMBOS_KEEPER_DIR: record, COMBOS_KEEPER_KEY: KEY };
  const child = spawn(process.execPath, ["--import", "tsx", script, join(API_DIR, "scripts/sportsCombosKeeperService.ts")], { cwd: API_DIR, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout?.on("data", (d: Buffer) => (out += d.toString()));
  child.stderr?.on("data", (d: Buffer) => (out += d.toString()));
  try {
    const started = Date.now();
    while (!/PORT (\d+)/.test(out)) {
      if (child.exitCode !== null || Date.now() - started > 60_000) throw new Error(`the service did not start: ${out.slice(-600)}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    const base = `http://127.0.0.1:${/PORT (\d+)/.exec(out)![1]}`;
    const res = await fetch(`${base}/healthz`);
    const health = (await res.json()) as { ok: boolean; service: string; record: string; recordRoutes: string; budgetMb: number; keeper: { ticks: number; sweeps: number; lastTick: unknown } };
    assert.equal(res.status, 200);
    assert.deepEqual([health.ok, health.service, health.record, health.recordRoutes, health.budgetMb], [true, "combos-keeper", "starting", "open to the key", 1_500]);
    assert.deepEqual([health.keeper.ticks, health.keeper.sweeps, health.keeper.lastTick], [0, 0, null], "a test never starts the keeper");
    assert.ok(!JSON.stringify(health).includes(KEY), "the key is on no health line");
    const shut = await fetch(`${base}/combos-record`);
    assert.deepEqual([shut.status, await shut.text()], [404, "not found"]);
    assert.equal((await fetch(`${base}/combos-record/state.json`, { headers: { "x-combos-key": "wrong-key-0123456789-abcdef" } })).status, 404);
    const open = await fetch(`${base}/combos-record/state.json`, { headers: { "x-combos-key": KEY } });
    assert.deepEqual([open.status, await open.text()], [200, '{"settleCursor":"abc"}']);
    const list = (await (await fetch(`${base}/combos-record`, { headers: { "x-combos-key": KEY } })).json()) as { files: Array<{ name: string }> };
    assert.deepEqual(list.files.map((f) => f.name), ["state.json"]);
    assert.equal((await fetch(`${base}/combos-record/state.json`, { method: "POST", headers: { "x-combos-key": KEY } })).status, 404);
    assert.equal((await fetch(`${base}/`)).status, 404, "it has no pages");
    assert.deepEqual(readdirSync(record), ["state.json"], "nothing was written: no keeper ran");
  } finally {
    child.kill("SIGKILL");
  }
});
