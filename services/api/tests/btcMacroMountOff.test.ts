/**
 * BTC_CURVE_INDEXES=off: the BTC curve service runs without the index, gold and oil page. Its
 * own file because the setting is read once, when the service module loads.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("BTC_CURVE_INDEXES=off: no /indexes, no files, no link, /healthz says it is off, the other pages answer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "macro-mount-off-"));
  const BRAND = "a-cerious-key-0123456789";
  Object.assign(process.env, { NODE_ENV: "test", BTC_CURVE_DATA_DIR: dir, BTC_CURVE_TOKEN: "k1", BTC_CURVE_COLLAR: "0", BTC_CURVE_INDEXES: "off", CERIOUS_PAGE_KEY: BRAND });
  const service = (await import("../scripts/btcCurveReportService")) as { handle: (req: IncomingMessage, res: ServerResponse) => Promise<void> };
  assert.equal(existsSync(join(dir, "indexes")), false);
  const server = createServer((req, res) => void service.handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const get = (path: string) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
  try {
    const h = (await (await get("/healthz")).json()) as { ok: boolean; indexes: unknown };
    assert.equal(h.ok, true);
    assert.equal(h.indexes, "off (BTC_CURVE_INDEXES)");
    assert.equal((await get("/indexes?k=k1")).status, 404);
    assert.equal((await get("/indexes/api/report?k=k1")).status, 404);
    assert.equal((await get(`/cerious/indexes?k=${BRAND}`)).status, 404);
    assert.equal((await get(`/cerious/indexes/api/outside?k=${BRAND}`)).status, 404);
    assert.ok(!(await (await get("/scorecard?k=k1&days=1")).text()).includes("/indexes"));
    assert.equal((await get("/api/replays?k=k1")).status, 200);
    assert.equal((await get(`/cerious?k=${BRAND}`)).status, 200);
  } finally {
    server.close();
  }
});
