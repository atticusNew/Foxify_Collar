/**
 * The index to the second and the settlement value's distribution. No network: the exchange's
 * seconds come from an injected fetch.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { IndexSeconds, fetchSecondPrices, settlementDist } from "../src/btcCurve/indexEstimate";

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
