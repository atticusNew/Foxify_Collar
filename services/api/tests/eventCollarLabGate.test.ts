/**
 * THE PRIVATE TEST VERSION IS THE OPERATOR'S, on the service that serves the public demo.
 *
 * Checked on the service's own handler, not on a reading of it:
 *   a visitor gets nothing from /lab or /api/lab/*: a browser is sent to the sign-in, a script
 *     gets the 403 every operator route gives, and neither body carries a figure;
 *   the access code, when one is set, opens the demo and not this;
 *   a signed-in browser reads it, and changes it only from the service's own page: the same
 *     request sent from another site is refused;
 *   no public page links to it and /healthz does not mention it;
 *   switched off, it is not there for anyone, the operator included;
 *   the shadow worker, which imports this service, does not start a second loop;
 *   the shadow run (/lab/shadow, /api/lab/shadow/*) is behind the same door, takes no
 *     instruction from anyone, and has a switch of its own.
 */

import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { mkdtempSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

const TOKEN = "op-secret-0123456789";
const dir = mkdtempSync(join(tmpdir(), "event-lab-gate-"));
process.env.NODE_ENV = "test";
process.env.EVENT_X_FUNNEL_PATH = join(dir, "funnel.json");
process.env.EVENT_X_LEDGER_PATH = join(dir, "demo-ledger.jsonl");
process.env.EVENT_X_ADMIN_TOKEN = TOKEN;
process.env.EVENT_X_ACCESS_CODES = "guest:visitor-code-1";
for (const k of Object.keys(process.env)) if (/^EVENT_X_LAB|^EVENT_X_DEV_NO_ADMIN$|^EVENT_X_ADMIN_SESSION_HOURS$|^EVENT_X_ADMIN_QUERY_TOKEN$/.test(k)) delete process.env[k];

let demo: typeof import("../scripts/eventProtectXDemoService");
let base = "";

before(async () => {
  demo = await import("../scripts/eventProtectXDemoService");
  await new Promise<void>((r) => demo.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(demo.server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise<void>((r) => demo.server.close(() => r()));
});

const BROWSER = { accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" };
const JSON_BODY = { "content-type": "application/json" };
const get = (path: string, headers: Record<string, string> = {}): Promise<Response> => fetch(`${base}${path}`, { redirect: "manual", headers });
const post = (path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> => fetch(`${base}${path}`, { method: "POST", redirect: "manual", headers: { ...JSON_BODY, ...headers }, body: JSON.stringify(body) });
const cookiePair = (res: Response): string => (res.headers.get("set-cookie") ?? "").split(";")[0];

const READS = ["/lab", "/api/lab/state", "/api/lab/games", "/api/lab/health", "/api/lab/export/tickets.csv", "/api/lab/export/fills.csv", "/api/lab/export/days", "/api/lab/export/log.jsonl?day=2026-11-24", "/lab/shadow", "/api/lab/shadow/state", "/api/lab/shadow/export/games.csv", "/api/lab/shadow/export/tickets.csv", "/api/lab/shadow/export/fills.csv"];
const WRITES: Array<[string, Record<string, unknown>]> = [
  ["/api/lab/buy/quote", { contract: "KXNBAGAME-26NOV23PORPHI-PHI", dollars: 50 }],
  ["/api/lab/buy", { contract: "KXNBAGAME-26NOV23PORPHI-PHI", dollars: 50, expect: 1 }],
  ["/api/lab/lock", { ticket: "T1", option: "all", expectCents: 0 }],
  ["/api/lab/rule/preview", { ticket: "T1", stakeBack: true }],
  ["/api/lab/rule", { ticket: "T1", stakeBack: true }],
  ["/api/lab/rule/cancel", { ticket: "T1" }],
  ["/api/lab/pause", { on: true }],
  ["/api/lab/reset", { sure: "start over" }],
];

test("lab gate: a visitor gets nothing, with or without the demo's access code", async () => {
  const visitor = await fetch(`${base}/access`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code: "visitor-code-1", next: "/" }).toString() });
  const invited = cookiePair(visitor);
  assert.ok(invited.length > 10, "the visitor's code is accepted by the demo");
  assert.equal((await get("/", { ...BROWSER, cookie: invited })).status, 200, "and opens the demo");

  for (const who of [{}, { cookie: invited }, { "x-admin-token": "not-the-token" }, { authorization: "Bearer nope" }] as Array<Record<string, string>>) {
    for (const path of READS) {
      const res = await get(path, who);
      const body = await res.text();
      assert.equal(res.status, 403, `${path} ${JSON.stringify(who)}`);
      assert.deepEqual(Object.keys(JSON.parse(body) as object).sort(), ["error", "message", "ok"], path);
      assert.ok(!/balance|ticket|Kalshi|paper/i.test(body), `${path}: nothing about the account in a refusal`);
    }
    for (const [path, body] of WRITES) {
      const res = await post(path, body, who);
      assert.equal(res.status, 403, `${path} ${JSON.stringify(who)}`);
      assert.equal(((await res.json()) as { error: string }).error, "admin_required");
    }
    // a browser is sent to the sign-in and back to the page; the files and the JSON are refused as to a script
    const page = await get("/lab", { ...BROWSER, ...who });
    assert.equal(page.status, 303);
    assert.equal(page.headers.get("location"), "/operator?next=%2Flab");
    assert.equal(await page.text(), "");
    assert.equal((await get("/api/lab/state", { ...BROWSER, ...who })).status, 403);
    assert.equal((await get("/api/lab/export/tickets.csv", { ...BROWSER, ...who })).status, 403);
    const shadowPage = await get("/lab/shadow", { ...BROWSER, ...who });
    assert.deepEqual([shadowPage.status, shadowPage.headers.get("location"), await shadowPage.text()], [303, "/operator?next=%2Flab%2Fshadow", ""]);
    assert.equal((await get("/api/lab/shadow/state", { ...BROWSER, ...who })).status, 403);
    assert.equal((await post("/api/lab/shadow/state", {}, who)).status, 403);
  }
  assert.equal(existsSync(join(dir, "lab")), false, "and nothing was read from disk or written for any of it");
  assert.equal(existsSync(join(dir, "lab-shadow")), false);
});

test("lab gate: no public page links to it, and the health check does not mention it", async () => {
  const invited = cookiePair(await fetch(`${base}/access`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code: "visitor-code-1", next: "/" }).toString() }));
  for (const path of ["/", "/board", "/receipts", "/partner", "/access", "/operator"]) {
    const res = await get(path, { ...BROWSER, cookie: invited });
    const body = await res.text();
    // /access sends a visitor who already has a code on to the demo
    assert.equal(res.status, path === "/access" ? 303 : 200, path);
    assert.ok(!/\/lab\b|api\/lab|Private test version|Shadow run/i.test(body + (res.headers.get("location") ?? "")), `${path} says nothing of it`);
  }
  const health = await (await get("/healthz")).text();
  assert.ok(!/lab|paper/i.test(health), health);
});

test("lab gate: the shadow run is the operator's too, is only read, and has its own switch", async () => {
  const page = await get("/lab/shadow", { "x-admin-token": TOKEN });
  assert.equal(page.status, 200);
  assert.match(page.headers.get("x-robots-tag") ?? "", /noindex/);
  assert.match(await page.text(), /Shadow run/);
  const state = (await (await get("/api/lab/shadow/state", { "x-admin-token": TOKEN })).json()) as { ok: boolean; games: { decided: number }; feed: { running: boolean }; lastLookAt: string | null };
  assert.deepEqual([state.ok, state.games.decided, state.feed.running, state.lastLookAt], [true, 0, false, null], "imported, not listening: nothing has been looked at and nothing bought");
  assert.equal(demo.LAB_SHADOW.cfg.dir, join(dir, "lab-shadow"), "an account of its own, in a folder of its own beside the ledger");
  assert.notEqual(demo.LAB_SHADOW.lab, demo.LAB);
  assert.equal(readdirSync(join(dir, "lab-shadow")).length, 0, "reading it writes nothing");

  // a signed-in browser: the sign-in page offers it, and it reads
  const signedIn = await fetch(`${base}/operator`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: TOKEN, next: "/lab/shadow" }).toString() });
  assert.deepEqual([signedIn.status, signedIn.headers.get("location")], [303, "/lab/shadow"]);
  const cookie = cookiePair(signedIn);
  assert.match(await (await get("/operator", { ...BROWSER, cookie })).text(), /href="\/lab\/shadow"[^>]*>Shadow run</);
  assert.equal((await get("/lab/shadow", { ...BROWSER, cookie })).status, 200);
  assert.equal((await get("/api/lab/shadow/export/games.csv", { cookie })).status, 200);

  // it takes no instruction, from the page or from a script with the token
  for (const path of ["/api/lab/shadow/state", "/api/lab/shadow/buy", "/api/lab/shadow/reset", "/lab/shadow"]) {
    assert.equal((await post(path, { sure: "start over" }, { cookie, "sec-fetch-site": "same-origin" })).status, 405, path);
    assert.equal((await post(path, { sure: "start over" }, { "x-admin-token": TOKEN })).status, 405, path);
  }

  // its own switch: off, it is not there, and the test version is as it was
  const cfg = demo.LAB_SHADOW.cfg as { on: boolean };
  cfg.on = false;
  try {
    for (const path of ["/lab/shadow", "/api/lab/shadow/state", "/api/lab/shadow/export/games.csv"]) assert.equal((await get(path, { "x-admin-token": TOKEN })).status, 404, path);
    assert.equal((await get("/lab", { "x-admin-token": TOKEN })).status, 200);
  } finally {
    cfg.on = true;
  }
});

test("lab gate: the operator reads it with the token or a sign-in, and changes it only from the service's own page", async () => {
  // a script: the token in a header
  const page = await get("/lab", { "x-admin-token": TOKEN });
  assert.equal(page.status, 200);
  assert.match(page.headers.get("x-robots-tag") ?? "", /noindex/);
  assert.match(await page.text(), /Private test version/);
  const state = (await (await get("/api/lab/state", { "x-admin-token": TOKEN })).json()) as { ok: boolean; mode: string; account: { balanceCents: number }; feed: { running: boolean } };
  assert.deepEqual([state.ok, state.mode, state.account.balanceCents], [true, "paper", 100_000]);
  assert.equal(state.feed.running, false, "imported, not listening: the loop is not started (the shadow worker imports this file too)");
  assert.equal(demo.LAB.cfg.dir, join(dir, "lab"), "its files sit in a folder beside the ledger");

  // a browser: sign in at /operator, and the page it lands on offers the link
  const signedIn = await fetch(`${base}/operator`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: TOKEN, next: "/lab" }).toString() });
  assert.equal(signedIn.status, 303);
  assert.equal(signedIn.headers.get("location"), "/lab", "signed in from the page's own redirect, the browser lands on it");
  const cookie = cookiePair(signedIn);
  assert.match(await (await get("/operator", { ...BROWSER, cookie })).text(), /href="\/lab"[^>]*>Private test version</);
  assert.equal((await get("/lab", { ...BROWSER, cookie })).status, 200);
  assert.equal((await get("/api/lab/state", { cookie })).status, 200);
  assert.equal((await get("/api/lab/export/tickets.csv", { cookie })).status, 200);

  // the same sign-in, sent from another site or from an address typed: every write is refused, and nothing changes
  for (const from of [{}, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { "sec-fetch-site": "none" }, { origin: "https://elsewhere.example" }] as Array<Record<string, string>>) {
    for (const [path, body] of WRITES) {
      const res = await post(path, body, { cookie, ...from });
      assert.equal(res.status, 403, `${path} ${JSON.stringify(from)}`);
    }
  }
  const still = (await (await get("/api/lab/state", { cookie })).json()) as { account: { paused: boolean } };
  assert.equal(still.account.paused, false);

  // from the page itself it goes through
  const paused = await post("/api/lab/pause", { on: true }, { cookie, "sec-fetch-site": "same-origin" });
  assert.equal(paused.status, 200);
  assert.deepEqual(await paused.json(), { ok: true, paused: true });
  assert.equal((await post("/api/lab/pause", { on: false }, { cookie, origin: base })).status, 200, "a browser that sends only Origin, and it is this service");
  assert.equal((await post("/api/lab/pause", { on: false }, { "x-admin-token": TOKEN, "sec-fetch-site": "cross-site" })).status, 200, "a script with the token is not a browser's sign-in");
  // a GET changes nothing, signed in or not
  assert.equal((await get("/api/lab/pause?on=true", { cookie, "sec-fetch-site": "same-origin" })).status, 404);
  assert.equal((await get("/api/lab/reset?sure=start+over", { "x-admin-token": TOKEN })).status, 404);
  assert.deepEqual(readdirSync(join(dir, "lab")).filter((n) => n.startsWith("state")), ["state.json"]);
});

test("lab gate: switched off, it is not there for anyone", async () => {
  const cfg = demo.LAB.cfg as { on: boolean };
  cfg.on = false;
  try {
    for (const who of [{}, { "x-admin-token": TOKEN }, BROWSER] as Array<Record<string, string>>) {
      for (const path of READS) assert.equal((await get(path, who)).status, 404, `${path} ${JSON.stringify(who)}`);
      for (const [path, body] of WRITES) assert.equal((await post(path, body, who)).status, 404, path);
    }
    assert.match(await (await get("/healthz")).text(), /event-protect-cross-venue-demo/, "the demo is as it was");
    assert.equal((await get("/", BROWSER)).status, 401, "and its own access code is still asked for");
  } finally {
    cfg.on = true;
  }
});
