/**
 * The index, gold and oil page on the BTC curve service: /indexes under the service's key, the
 * same page under the brand at /cerious/indexes, and a line in /healthz. Its own file because
 * the service reads its settings once, when its module loads. Under NODE_ENV=test the service
 * starts no cycle, so nothing here reaches a network: the page is the one shown before the
 * first reading.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("on the curve service: /indexes under the service's key, /cerious/indexes under the brand's, each key opening its own only", async () => {
  const dir = mkdtempSync(join(tmpdir(), "macro-mount-"));
  const BRAND = "a-cerious-key-0123456789";
  Object.assign(process.env, { NODE_ENV: "test", BTC_CURVE_DATA_DIR: dir, BTC_CURVE_TOKEN: "k1", BTC_CURVE_COLLAR: "0", CERIOUS_PAGE_KEY: BRAND });
  for (const name of ["BTC_CURVE_INDEXES", "MACRO_DATA_DIR", "MACRO_OPTIONS_TRADIER_TOKEN", "MACRO_OPTIONS_FEED_URL", "MACRO_OPTIONS_FEED_FILE"]) delete process.env[name];
  const service = (await import("../scripts/btcCurveReportService")) as { handle: (req: IncomingMessage, res: ServerResponse) => Promise<void> };
  const server = createServer((req, res) => void service.handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const get = async (path: string): Promise<{ status: number; type: string; text: string }> => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
    return { status: r.status, type: r.headers.get("content-type") ?? "", text: await r.text() };
  };
  try {
    const h = JSON.parse((await get("/healthz")).text) as { ok: boolean; indexes: { warm: boolean; cycles: number; optionSource: string; data: { dir?: string } } };
    assert.equal(h.ok, true);
    assert.deepEqual([h.indexes.warm, h.indexes.cycles, h.indexes.optionSource], [false, 0, "none connected: no fair prices are shown"]);
    assert.ok(JSON.stringify(h.indexes.data).includes(join(dir, "indexes")), "its files sit in their own folder inside the service's");

    // the service's key: the page (told to wait before the first reading) and every call
    const page = await get("/indexes?k=k1");
    assert.equal(page.status, 503);
    assert.match(page.type, /text\/html/);
    assert.match(page.text, /First reading in progress/);
    assert.equal((await get("/indexes/?k=k1")).status, 503);
    for (const call of ["/indexes/api/report", "/indexes/api/outside", "/indexes/api/row?ticker=X"]) {
      const r = await get(`${call}${call.includes("?") ? "&" : "?"}k=k1`);
      assert.equal(r.status, 503, call);
      assert.deepEqual(JSON.parse(r.text), { ok: false, error: "warming up" }, call);
    }
    assert.deepEqual(JSON.parse((await get("/indexes/api/episodes?k=k1")).text), { minCycles: 2, open: [], episodes: [] });
    assert.equal((await get("/indexes/api/nothing?k=k1")).status, 404);
    // the other pages link to it
    assert.ok((await get("/scorecard?k=k1&days=1")).text.includes('<a href="/indexes?k=k1">Indexes, gold, oil</a>'));

    // without the key, or with the brand's: nothing
    assert.equal((await get("/indexes")).status, 401);
    assert.equal((await get("/indexes/api/report")).status, 401);
    assert.ok([401, 403].includes((await get(`/indexes?k=${BRAND}`)).status));
    assert.ok(!(await get(`/indexes?k=${BRAND}`)).text.includes("First reading"));

    // the brand's key: the tab, the two calls an engine may make, and no more
    const tab = await get(`/cerious/indexes?k=${BRAND}`);
    assert.equal(tab.status, 503);
    assert.ok(tab.text.includes("First reading in progress") && tab.text.includes("Analytics by") && tab.text.includes(`href="/cerious/indexes?k=${BRAND}"`));
    assert.equal((await get(`/cerious/indexes/api/outside?k=${BRAND}`)).status, 503);
    assert.equal((await get(`/cerious/indexes/api/row?k=${BRAND}&ticker=X`)).status, 503);
    assert.equal((await get(`/cerious/indexes/api/report?k=${BRAND}`)).status, 404);
    assert.equal((await get(`/cerious/indexes/api/episodes?k=${BRAND}`)).status, 404);
    assert.equal((await get("/cerious/indexes?k=k1")).status, 404, "the service's key does not open the brand's pages");
    assert.equal((await get("/cerious/indexes")).status, 404);
    // every brand page carries the new tab
    assert.ok((await get(`/cerious?k=${BRAND}`)).text.includes(`href="/cerious/indexes?k=${BRAND}"`));
  } finally {
    server.close();
  }
});
