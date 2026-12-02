/**
 * The pairs model as a table against the index (pairsTable.ts): read the way a partner's engine
 * reads it, it has to give the model's own price at any index level and any second it covers.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { fifteenWidths, settlementDist } from "../src/btcCurve/indexEstimate";
import { modelProb, type Horizon } from "../src/btcCurve/pairs";
import { PAIRS_TABLE_MAX_POINTS, PAIRS_TABLE_MIN_POINTS, pairsGoodUntilMs, pairsTable, readPairsTable } from "../src/btcCurve/pairsTable";

const CLOSE = Date.parse("2026-11-10T21:30:00Z");
const SPOT = 73_700;
const VOL = 45;
const STRIKES = [73_500, 73_650, 73_700, 73_750, 73_900];

/** The model itself, cents, unrounded: what the table has to reproduce. */
function direct(horizon: Horizon, strike: number, indexUsd: number, atMs: number, volPct = VOL): number {
  const leftSec = (CLOSE - atMs) / 1000;
  const dist = settlementDist({ spotUsd: indexUsd, volPct, leftSec });
  assert.ok(dist);
  return 100 * modelProb(dist.meanUsd, strike, dist.sigmaUsd, horizon === "fifteen" ? fifteenWidths(leftSec) : null);
}

const set = (horizon: Horizon, strikes = STRIKES) => ({ horizon, settlesAt: new Date(CLOSE).toISOString(), pairs: strikes.map((strike) => ({ strike })) });

test("read between entries and by the clock, the table gives the model's own price at any index level and second it covers", () => {
  // the worst miss against the model itself, cents: up to 80 seconds before the close, and in the tables that end at the closing minute
  let worstFar = 0;
  let worstNear = 0;
  let checks = 0;
  for (const horizon of ["fifteen", "hourly", "daily"] as Horizon[]) {
    // from most of an hour out to the last table before the closing minute
    for (const leftSec of [3300, 1800, 840, 600, 300, 180, 120, 90, 75, 70, 65, 63]) {
      for (const volPct of [15, VOL, 110]) {
        const nowMs = CLOSE - leftSec * 1000;
        const t = pairsTable(set(horizon), { centerUsd: SPOT, volPct, nowMs, maxValidSec: 10 });
        assert.ok(t, `${horizon} with ${leftSec}s left`);
        const t0 = Date.parse(t.computedAt);
        const t1 = Date.parse(t.validUntil);
        assert.equal(t0, nowMs);
        for (const strike of STRIKES) {
          // off the grid in level, and at every second the table covers: the model is worked on whole seconds, as the index prints are
          for (let k = 0; k <= 40; k += 1) {
            const indexUsd = t.from + (t.step * (t.count - 1) * (k + 0.37)) / 41;
            for (let atMs = t0; atMs <= t1; atMs += 1000) {
              const read = readPairsTable(t, strike, indexUsd, atMs);
              assert.ok(read !== null);
              const miss = Math.abs(read - direct(horizon, strike, indexUsd, atMs, volPct));
              if (leftSec >= 90) worstFar = Math.max(worstFar, miss);
              else worstNear = Math.max(worstNear, miss);
              checks += 1;
            }
          }
        }
      }
    }
  }
  assert.ok(checks > 100_000);
  assert.ok(worstFar < 0.15, `worst miss ${worstFar.toFixed(3)} cents with 80 seconds or more left`);
  assert.ok(worstNear < 0.25, `worst miss ${worstNear.toFixed(3)} cents in the last tables before the closing minute`);
});

test("the table's shape: centred on our index figure, an odd count inside its bounds, wide enough for the index's move over its life, whole-second stamps one interval apart", () => {
  for (const leftSec of [3300, 840, 300, 120, 75]) {
    const nowMs = CLOSE - leftSec * 1000 + 437;
    const t = pairsTable(set("fifteen"), { centerUsd: SPOT + 0.126, volPct: VOL, nowMs, maxValidSec: 10 });
    assert.ok(t);
    assert.equal(t.center, SPOT + 0.13);
    assert.equal(t.count % 2, 1);
    assert.ok(t.count >= PAIRS_TABLE_MIN_POINTS && t.count <= PAIRS_TABLE_MAX_POINTS);
    assert.ok(Math.abs(t.from + (t.step * (t.count - 1)) / 2 - t.center) < 0.011, "the middle entry is the index figure");
    const reach = (t.step * (t.count - 1)) / 2;
    assert.ok(reach >= 0.0015 * SPOT - 1 && reach <= 0.02 * SPOT + 1, `reach ${reach}`);
    assert.equal(Date.parse(t.computedAt), Math.floor(nowMs / 1000) * 1000, "as of the whole second");
    assert.equal(Date.parse(t.computedAt) % 1000, 0);
    assert.ok(Date.parse(t.validUntil) - Date.parse(t.computedAt) <= 10_000);
    assert.ok(Date.parse(t.validUntil) <= CLOSE - 61_000, "ends before the closing minute opens");
    for (const row of t.rows.values()) {
      assert.deepEqual([row.at.length, row.atEnd.length], [t.count, t.count]);
      assert.ok(row.at.every((v, i) => v >= 0 && v <= 100 && (i === 0 || v >= row.at[i - 1])), "Yes is worth more the higher the index");
      assert.ok(row.at.every((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6), "to a hundredth of a cent");
    }
  }
  // a wild hour: the reach is capped and the count is capped, and the step widens rather than the table growing
  const wild = pairsTable(set("hourly"), { centerUsd: SPOT, volPct: 2000, nowMs: CLOSE - 3_000_000, maxValidSec: 10 });
  assert.ok(wild);
  assert.ok((wild.step * (wild.count - 1)) / 2 <= 0.02 * SPOT + 1);
  assert.ok(wild.count <= PAIRS_TABLE_MAX_POINTS);
});

test("no table into the closing minute, without a vol or an index figure, or past the end of the reading", () => {
  const at = (leftSec: number) => pairsTable(set("fifteen"), { centerUsd: SPOT, volPct: VOL, nowMs: CLOSE - leftSec * 1000, maxValidSec: 10 });
  // 71 seconds out a ten second table still ends a second before the closing minute opens
  assert.equal(Date.parse(at(71)!.validUntil), CLOSE - 61_000);
  // closer in it is shortened to end there
  const short = at(65);
  assert.ok(short);
  assert.deepEqual([Date.parse(short.validUntil) - Date.parse(short.computedAt), Date.parse(short.validUntil)], [4000, CLOSE - 61_000]);
  assert.ok(at(63));
  // under two seconds of use and there is none; nor inside the closing minute, at the close, or after it
  for (const left of [62, 61, 60, 30, 1, 0, -5]) assert.equal(at(left), null, `${left}s left`);

  const base = { centerUsd: SPOT, volPct: VOL, nowMs: CLOSE - 600_000, maxValidSec: 10 };
  assert.ok(pairsTable(set("hourly"), base));
  assert.equal(pairsTable(set("hourly"), { ...base, volPct: null }), null);
  assert.equal(pairsTable(set("hourly"), { ...base, volPct: 0 }), null);
  assert.equal(pairsTable(set("hourly"), { ...base, centerUsd: 0 }), null);
  assert.equal(pairsTable(set("hourly", []), base), null, "no strikes, no table");

  // a table does not outlive the reading it was worked from
  const ending = pairsTable(set("hourly"), { ...base, goodUntilMs: base.nowMs + 4500 });
  assert.ok(ending);
  assert.equal(Date.parse(ending.validUntil), base.nowMs + 4000);
  assert.equal(pairsTable(set("hourly"), { ...base, goodUntilMs: base.nowMs + 1500 }), null);
  assert.equal(pairsTable(set("hourly"), { ...base, goodUntilMs: base.nowMs - 1 }), null);

  // outside its levels or its time the lookup gives nothing rather than a guess
  const t = pairsTable(set("hourly"), base)!;
  const mid = t.center;
  const t0 = Date.parse(t.computedAt);
  assert.ok(readPairsTable(t, 73_700, mid, t0) !== null);
  assert.equal(readPairsTable(t, 73_700, t.from - 0.01, t0), null);
  assert.equal(readPairsTable(t, 73_700, t.from + t.step * (t.count - 1) + 0.01, t0), null);
  assert.equal(readPairsTable(t, 73_700, mid, t0 - 1), null);
  assert.equal(readPairsTable(t, 73_700, mid, Date.parse(t.validUntil) + 1), null);
  assert.equal(readPairsTable(t, 12_345, mid, t0), null, "a strike the table does not carry");
});

test("a reading is good for three of its intervals and never less than half a minute", () => {
  const at = "2026-11-10T21:16:00.000Z";
  assert.equal(pairsGoodUntilMs({ at, intervalSec: 10 }) - Date.parse(at), 30_000);
  assert.equal(pairsGoodUntilMs({ at, intervalSec: 5 }) - Date.parse(at), 30_000);
  assert.equal(pairsGoodUntilMs({ at, intervalSec: 30 }) - Date.parse(at), 90_000);
});
