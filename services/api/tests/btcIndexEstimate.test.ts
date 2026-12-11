/**
 * The index to the second and the settlement value's distribution. No network: the exchange's
 * seconds come from an injected fetch.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { IndexSeconds, fetchSecondPrices, fetchTradeSeconds, fifteenWidths, settlementDist } from "../src/btcCurve/indexEstimate";

const T = 1_796_000_000;

/** An index path by second and the series the two sources would publish for it: the 60-print average, and an exchange at a premium. */
function sources(index: (sec: number) => number, fromSec: number, toSec: number, premiumUsd = 68): { avg: Array<[number, number]>; raw: Array<[number, number]> } {
  const avg: Array<[number, number]> = [];
  const raw: Array<[number, number]> = [];
  for (let s = fromSec; s <= toSec; s += 1) {
    let sum = 0;
    for (let k = 0; k < 60; k += 1) sum += index(s - k);
    avg.push([s * 1000, sum / 60]);
    raw.push([s * 1000, index(s) + premiumUsd]);
  }
  return { avg, raw };
}

test("the estimate puts the last minute's movement back on the published average, and the exchange's premium cancels", () => {
  // flat at 75,000, then up $2 a second for the last 40 seconds
  const index = (s: number) => 75_000 + Math.max(0, s - (T - 40)) * 2;
  const { avg, raw } = sources(index, T - 200, T);
  const x = new IndexSeconds(avg, raw);
  const r = x.reading();
  assert.ok(r);
  assert.equal(r.atMs, T * 1000);
  assert.ok(Math.abs(r.avgUsd - (75_000 + (2 * (40 * 41)) / 2 / 60)) < 1e-6, "the published print is the average of the last 60: 75,027.33 while the index is at 75,080");
  assert.equal(r.estUsd, 75_080, "the estimate is the index itself");
  assert.equal(new IndexSeconds(avg, sources(index, T - 200, T, -250).raw).reading()?.estUsd, 75_080, "whatever the exchange's premium or discount");
  assert.equal(x.estimateAt(T - 100), 75_000);

  // the exchange a second or two behind the index print: the estimate is taken where both are and carried by the average's own move
  const late = new IndexSeconds(avg, raw.filter(([ms]) => ms <= (T - 2) * 1000)).reading();
  assert.ok(late && late.estUsd !== null);
  assert.ok(Math.abs(late.estUsd - 75_080) < 4, `two seconds of a $2 a second move, less the average's own: ${late.estUsd}`);
});

test("without a full minute of the exchange's seconds there is no estimate, and the reading says so", () => {
  const { avg, raw } = sources(() => 75_000, T - 200, T);
  assert.deepEqual(new IndexSeconds(avg, []).reading(), { atMs: T * 1000, avgUsd: 75_000, estUsd: null });
  assert.equal(new IndexSeconds(avg, raw.slice(-30)).reading()?.estUsd, null, "half a minute of seconds is not enough");
  assert.equal(new IndexSeconds(avg, raw.filter(([ms]) => ms <= (T - 30) * 1000)).reading()?.estUsd, null, "seconds that stop half a minute back are not used");
  assert.equal(new IndexSeconds([], raw).reading(), null);
});

test("the settlement value before the closing minute: the index is its mean, and the closing average takes about 40 seconds off the time it has to move", () => {
  const perSecond = (75_000 * 0.5) / Math.sqrt(365 * 24 * 3600);
  const hour = settlementDist({ spotUsd: 75_000, volPct: 50, leftSec: 3600 });
  assert.ok(hour);
  assert.equal(hour.meanUsd, 75_000);
  assert.ok(Math.abs(hour.sigmaUsd - perSecond * Math.sqrt(3600 - 61 + 20.5028)) < 0.01);
  // two minutes out a plain two-minute move overstates the width by a fifth
  const two = settlementDist({ spotUsd: 75_000, volPct: 50, leftSec: 120 });
  assert.ok(two && Math.abs(two.sigmaUsd / (perSecond * Math.sqrt(120)) - 0.81) < 0.01, `${two?.sigmaUsd}`);
  assert.equal(settlementDist({ spotUsd: 75_000, volPct: 0, leftSec: 120 }), null);
  assert.equal(settlementDist({ spotUsd: 0, volPct: 50, leftSec: 120 }), null);
  assert.equal(settlementDist({ spotUsd: 75_000, volPct: undefined, leftSec: 120 }), null);
});

test("inside the closing minute the prints already in are fixed: the mean walks to the settlement value and the width to nothing", () => {
  // a close at C; the index stood at 75,000 and stepped up $90 half a minute before it
  const C = T;
  const index = (s: number) => (s >= C - 30 ? 75_090 : 75_000);
  const settles = (() => {
    let sum = 0;
    for (let s = C - 60; s <= C - 1; s += 1) sum += index(s);
    return sum / 60;
  })();
  assert.equal(settles, 75_045);
  const perSecond = (75_090 * 0.5) / Math.sqrt(365 * 24 * 3600);
  let lastSigma = Infinity;
  for (const left of [45, 20, 5, 2, 1]) {
    const u = C - left;
    const { avg, raw } = sources(index, C - 200, u);
    const x = new IndexSeconds(avg, raw);
    const seen = x.closingSeenUsd(C);
    assert.ok(seen !== null, `seen at ${left}s`);
    // the closing window's prints so far are labels C-60 .. u
    let want = 0;
    for (let s = C - 60; s <= u; s += 1) want += index(s);
    assert.ok(Math.abs(seen - want) < 1e-3, `${left}s left: seen ${seen} against ${want}`);
    const d = settlementDist({ spotUsd: x.reading()?.estUsd as number, volPct: 50, leftSec: left, seenUsd: seen });
    assert.ok(d);
    // the index does not move again in this path, so the mean is the settlement value once the step is in
    if (left <= 30) assert.ok(Math.abs(d.meanUsd - settles) < 0.01, `${left}s left: mean ${d.meanUsd}`);
    else assert.ok(Math.abs(d.meanUsd - 75_000) < 0.01, "before the step the mean is where the index stands");
    assert.ok(d.sigmaUsd < lastSigma, "the width only falls");
    lastSigma = d.sigmaUsd;
    if (left === 20) {
      const n = 19;
      assert.ok(Math.abs(d.sigmaUsd - perSecond * Math.sqrt((n * (n + 1) * (2 * n + 1)) / 6 / 3600)) < 0.01, "19 prints still to come, each move counted for the prints after it");
    }
    if (left === 1) assert.equal(d.sigmaUsd, 0, "at the last print the settlement value is known");
  }
  const far = sources(index, C - 300, C - 90);
  assert.equal(new IndexSeconds(far.avg, far.raw).closingSeenUsd(C), null, "outside the closing minute there is nothing seen");
  const gap = sources(index, C - 200, C - 20);
  assert.equal(new IndexSeconds(gap.avg, gap.raw.filter(([ms]) => ms > (C - 110) * 1000)).closingSeenUsd(C), null, "a missing second of the minute before leaves it unknown; the model then falls back to the index");
  // without the seen sum the mean is the index and the width is still the closing minute's
  const d = settlementDist({ spotUsd: 75_090, volPct: 50, leftSec: 20 });
  assert.ok(d && d.meanUsd === 75_090 && d.sigmaUsd > 0);
});

test("the exchange's seconds: stamped at the end of the second, sorted, bad rows dropped; a refusal or a timeout is an error for the caller", async () => {
  const urls: string[] = [];
  const ok = (async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify([[(T + 1) * 1000, "1", "2", "0", "75010.50", "3"], [T * 1000, "1", "2", "0", "75000.25", "3"], ["x", 0, 0, 0, "1"], [(T + 2) * 1000, 0, 0, 0, "0"]]), { status: 200 });
  }) as unknown as typeof fetch;
  assert.deepEqual(await fetchSecondPrices(T - 0.4, T + 3, ok), [[(T + 1) * 1000, 75000.25], [(T + 2) * 1000, 75010.5]]);
  assert.match(urls[0], new RegExp(`/api/v3/klines\\?symbol=BTCUSDT&interval=1s&startTime=${(T - 1) * 1000}&endTime=${(T + 3) * 1000}&limit=1000$`));
  const refused = (async () => new Response("{}", { status: 451 })) as unknown as typeof fetch;
  await assert.rejects(fetchSecondPrices(T, T + 3, refused), /HTTP 451/);
  const notList = (async () => new Response(JSON.stringify({ code: -1 }), { status: 200 })) as unknown as typeof fetch;
  await assert.rejects(fetchSecondPrices(T, T + 3, notList), /not a list/);
  // a source that never answers: the read gives up on its own timeout (the timer below only keeps the test's event loop alive)
  const hangs = ((_: string, init?: RequestInit) =>
    new Promise((_res, rej) => {
      const alive = setInterval(() => {}, 5);
      init?.signal?.addEventListener("abort", () => {
        clearInterval(alive);
        rej(new Error("aborted"));
      });
    })) as unknown as typeof fetch;
  await assert.rejects(fetchSecondPrices(T, T + 3, hangs, 20), /aborted/);
});

test("two exchanges: the estimate takes the mean of their distances from their own averages, and one that is short of a full minute is left out", () => {
  // the index stepped up $90 twenty seconds ago; one exchange saw $90 of it and the other $60
  const { avg, raw } = sources((s) => (s > T - 20 ? 75_090 : 75_000), T - 200, T);
  const other = sources((s) => (s > T - 20 ? 75_060 : 75_000), T - 200, T, -15).raw;
  assert.equal(new IndexSeconds(avg, raw).reading()?.estUsd, 75_090);
  assert.equal(new IndexSeconds(avg, other).reading()?.estUsd, 75_070);
  assert.equal(new IndexSeconds(avg, raw, other).reading()?.estUsd, 75_080, "the mean of the two, whatever each one's premium");
  assert.equal(new IndexSeconds(avg, raw, other.slice(-30)).reading()?.estUsd, 75_090, "half a minute of the second one is not enough: the first carries it");
  assert.equal(new IndexSeconds(avg, [], other).reading()?.estUsd, 75_070, "and the second alone when the first is out");
  assert.equal(new IndexSeconds(avg, [], []).reading()?.estUsd, null);
});

test("only whole seconds are blended: where one exchange stops a few seconds short the other carries the print alone, and alone it is carried up to eight seconds and no further", () => {
  // the index stepped up $90 three seconds ago. The fresh exchange has it; the other one's copy stops five seconds back, before the step
  const { avg, raw } = sources((s) => (s > T - 3 ? 75_090 : 75_000), T - 200, T);
  const stale = sources((s) => (s > T - 3 ? 75_090 : 75_000), T - 200, T - 5, 12).raw;
  assert.equal(new IndexSeconds(avg, raw).reading()?.estUsd, 75_090);
  assert.equal(new IndexSeconds(avg, stale, raw).reading()?.estUsd, 75_090, "the stale copy is not averaged in: it has no second at the print");
  // alone, the stale copy is carried by the average's own move: $4.50 of the $90 step, which is what being five seconds old costs here
  assert.equal(new IndexSeconds(avg, stale).reading()?.estUsd, 75_004.5);
  assert.equal(new IndexSeconds(avg, sources(() => 75_000, T - 200, T - 8).raw).reading()?.estUsd, 75_004.5, "eight seconds old is still used");
  assert.equal(new IndexSeconds(avg, sources(() => 75_000, T - 200, T - 9).raw).reading()?.estUsd, null, "nine is not: the page says average");
});

test("Coinbase by the second from its trades: the last trade of each whole second, stamped at its end; the newest second, which may not be over, is left out and nothing is carried past it; pages back to the second asked for and no further", async () => {
  const urls: string[] = [];
  const trade = (id: number, sec: number, price: number) => ({ trade_id: id, time: new Date(sec * 1000).toISOString().replace("Z", "123Z"), price: price.toFixed(2), size: "0.01", side: "sell" });
  // newest first. Second T+3 (trades after T+2 up to T+3) holds two trades, T+2 none, T+1 one
  const one = (async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify([trade(9, T + 2.5, 75_012), trade(8, T + 2.2, 75_011), trade(7, T + 0.4, 75_005), { trade_id: 6, time: "never", price: "1" }, trade(5, T - 0.5, 75_001)]), { status: 200 });
  }) as unknown as typeof fetch;
  // the copy served can be five seconds old: asked at T+8, it still ends at the trade of T+2.5, and the series stops at the last whole second it shows
  assert.deepEqual(await fetchTradeSeconds(T, T + 8, one), [
    [T * 1000, 75_001],
    [(T + 1) * 1000, 75_005],
    [(T + 2) * 1000, 75_005],
  ]);
  assert.match(urls[0], /\/products\/BTC-USD\/trades\?limit=1000$/);
  assert.equal(urls.length, 1, "a page that is not full is the whole of it");
  assert.deepEqual(await fetchTradeSeconds(T + 2, T + 8, one), [[(T + 2) * 1000, 75_005]], "a quiet second asked for on its own still carries the price before it");

  // a burst: a thousand trades a second. The read pages back with the oldest id until it has the second asked for
  const pages: string[] = [];
  const burst = (async (url: string) => {
    pages.push(url);
    const after = Number(new URL(url).searchParams.get("after") ?? 1_000_000);
    const rows = [];
    for (let id = after - 1; id > after - 1001; id -= 1) rows.push(trade(id, T + 10 - (1_000_000 - id) / 1000, 75_000 + Math.floor((1_000_000 - id) / 1000)));
    return new Response(JSON.stringify(rows), { status: 200 });
  }) as unknown as typeof fetch;
  const got = await fetchTradeSeconds(T + 8, T + 10, burst);
  assert.deepEqual(pages.map((u) => new URL(u).searchParams.get("after")), [null, "999000"]);
  assert.deepEqual(got, [[(T + 8) * 1000, 75_002], [(T + 9) * 1000, 75_001]]);
  pages.length = 0;
  const capped = await fetchTradeSeconds(T - 60, T + 10, burst);
  assert.equal(pages.length, 4, "four pages at most: a minute it cannot cover is left to the other exchange");
  assert.deepEqual(capped[0], [(T + 6) * 1000, 75_004]);

  const refused = (async () => new Response("{}", { status: 429 })) as unknown as typeof fetch;
  await assert.rejects(fetchTradeSeconds(T, T + 3, refused), /HTTP 429/);
  const notList = (async () => new Response(JSON.stringify({ message: "x" }), { status: 200 })) as unknown as typeof fetch;
  await assert.rejects(fetchTradeSeconds(T, T + 3, notList), /not a list/);
  const empty = (async () => new Response("[]", { status: 200 })) as unknown as typeof fetch;
  await assert.rejects(fetchTradeSeconds(T, T + 3, empty), /no trades/);
});

test("the 15-minute contract's two widths: nine in ten near the model's own five minutes out and more, one in five at twice it inside two minutes, and the wide one grows with the time left", () => {
  const near = (w: { weight: number; narrow: number; wide: number }) => [w.weight, w.narrow, w.wide].map((v) => Math.round(v * 1000) / 1000);
  assert.deepEqual(near(fifteenWidths(840)), [0.9, 1.05, 3.07]);
  assert.deepEqual(near(fifteenWidths(600)), [0.9, 1.05, 2.885]);
  assert.deepEqual(near(fifteenWidths(300)), [0.9, 1.05, 2.504]);
  assert.deepEqual(near(fifteenWidths(210)), [0.85, 0.975, 2.308]);
  assert.deepEqual(near(fifteenWidths(120)), [0.8, 0.9, 2]);
  assert.deepEqual(near(fifteenWidths(30)), [0.8, 0.9, 2]);
  assert.deepEqual(near(fifteenWidths(0)), [0.8, 0.9, 2]);
  assert.deepEqual(near(fifteenWidths(86_400)), [0.9, 1.05, 4]);
});
