/**
 * THE ACCESS CODE: the hosted member page and the demo, open by invitation while a code is set.
 *
 * Held here, against the two services as they run with codes set:
 *   - a browser that has not entered a code gets the code's page and nothing of what is behind it;
 *   - a right code sets the cookie and goes on to the page that was asked for, never anywhere else;
 *   - a wrong code and too many attempts go back to the page with a line, and set nothing;
 *   - the member page's session does not count without the access cookie; the extension's key,
 *     the operator and the venue's callback are not asked for a code;
 *   - a code is never on a page, in an address, in the health view or in a note;
 *   - taking a code out of the list ends the sign-ins made with it, and no others.
 *
 * With no code set neither service has a gate: every other test in the lane runs that way.
 */

import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { mkdtempSync } from "node:fs";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ACCESS_COOKIE,
  ACCESS_TTL_MS,
  accessCodeEntered,
  accessCodeOfCookie,
  accessCookieHeader,
  accessGateFromEnv,
  accessTally,
  inlineMark,
  mintAccessCookie,
  renderAccessGateHtml,
  safeBack,
} from "../src/eventCollar/crossVenue/accessGate";
import { MemberSessions, memberAppConfigFromEnv } from "../src/eventCollar/crossVenue/memberApp";
import type { GameMarketRow, OneQuoteResult } from "../scripts/eventProtectXDemoService";

const STX_CODE = "Harbor-Finch-4821";
const BOARD_CODE = "Quiet-Meadow-7730";
const DEMO_CODE = "Open-Field-2026";
const TOKEN = "op-secret-0123456789";
const LOCK_KEY = "lock-key-0123456789";
const DAY = 86_400_000;

const dir = mkdtempSync(join(tmpdir(), "access-gate-"));
process.env.NODE_ENV = "test";
process.env.EVENT_SHADOW_LEDGER_PATH = join(dir, "ledger.jsonl");
process.env.EVENT_SHADOW_LOCK_LEDGER_PATH = join(dir, "lock-ledger.jsonl");
process.env.EVENT_LASTLEG_LEDGER_PATH = join(dir, "lastleg.jsonl");
process.env.EVENT_HEDGE_RECEIPTS_PATH = join(dir, "hedge-receipts.jsonl");
process.env.EVENT_X_FUNNEL_PATH = join(dir, "funnel.json");
process.env.EVENT_X_LEDGER_PATH = join(dir, "demo-ledger.jsonl");
process.env.EVENT_X_ADMIN_TOKEN = TOKEN;
process.env.EVENT_SHADOW_LOCK_KEY = LOCK_KEY;
process.env.MEMBER_APP_HOSTNAME = "stx.lockin.test";
process.env.MEMBER_APP_ACCESS_CODES = `stx:${STX_CODE}, board:${BOARD_CODE}, short:abc`;
process.env.EVENT_X_ACCESS_CODES = `demo:${DEMO_CODE}`;
delete process.env.MEMBER_APP_HOST;
delete process.env.MEMBER_APP_CONTACT;
for (const k of Object.keys(process.env)) if (/^EVENT_HEDGE_(?!RECEIPTS_PATH)|^EVENT_SHADOW_ALERT_|^EVENT_X_DEV_NO_ADMIN$|^EVENT_X_ADMIN_SESSION_HOURS$|^EVENT_X_ADMIN_QUERY_TOKEN$|^EVENT_X_CONTACT_EMAIL$/.test(k)) delete process.env[k];

let worker: typeof import("../scripts/eventShadowWorker");
let demo: typeof import("../scripts/eventProtectXDemoService");
let base = "";
let demoBase = "";

before(async () => {
  worker = await import("../scripts/eventShadowWorker");
  const { config } = memberAppConfigFromEnv(
    { MEMBER_APP_HOST: "http://127.0.0.1:9", MEMBER_APP_CLIENT_ID: "cid", MEMBER_APP_CLIENT_SECRET: "sec", MEMBER_APP_TOKEN_KEY: "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff", MEMBER_APP_TOKENS_PATH: join(dir, "member-tokens.json") },
    { redirectUri: "http://127.0.0.1/cb", storePath: join(dir, "unused.json") },
  );
  assert.ok(config);
  worker.wireLockEngine({
    listGameMarkets: async (): Promise<GameMarketRow[]> => [],
    quoteOne: async (): Promise<OneQuoteResult> => ({ ok: false, status: 404, body: { ok: false } }) as unknown as OneQuoteResult,
    venueClient: null,
    memberSessions: new MemberSessions(config),
  });
  await new Promise<void>((r) => worker.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(worker.server.address() as AddressInfo).port}`;
  demo = await import("../scripts/eventProtectXDemoService");
  await new Promise<void>((r) => demo.server.listen(0, "127.0.0.1", () => r()));
  demoBase = `http://127.0.0.1:${(demo.server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise<void>((r) => worker.server.close(() => r()));
  await new Promise<void>((r) => demo.server.close(() => r()));
});

const get = (url: string, headers: Record<string, string> = {}): Promise<Response> => fetch(url, { redirect: "manual", headers });
const cookiePair = (res: Response): string => (res.headers.get("set-cookie") ?? "").split(";")[0];
let caller = 0;
/** Enter a code the way the page does: in the body of a form. Each call is its own caller unless one is named. */
const enter = (at: string, code: string, next?: string, who?: string): Promise<Response> =>
  fetch(at, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": who ?? `10.0.0.${(caller += 1)}` },
    body: new URLSearchParams({ code, ...(next ? { next } : {}) }).toString(),
  });
/** fetch drops a custom Host header, so the raw client for the page's own host */
const onHost = (path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
  new Promise<{ status: number; location: string | null; setCookie: string; text: string }>((resolve, reject) => {
    const req = httpRequest(`${base}${path}`, { method: opts.method ?? "GET", headers: { host: "stx.lockin.test", ...(opts.headers ?? {}) }, setHost: false }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, location: (res.headers.location as string | undefined) ?? null, setCookie: String(res.headers["set-cookie"]?.[0] ?? ""), text }));
    });
    req.on("error", reject);
    req.end(opts.body);
  });
/** the words a visitor reads, with the markup and the inline mark taken out */
const wordsOf = (html: string): string => html.replace(/<svg[\s\S]*?<\/svg>/g, " ").replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
/** nothing of what is behind the gate: no venue, no feature, no figure, no script */
const saysNothing = (html: string, what: string): void => {
  assert.doesNotMatch(wordsOf(html), /STX|floor|cap\b|limit|stake|tier|position|balance|\$|guarantee|protect|risk-free/i, what);
  assert.ok(!html.includes("<script") && !html.includes("\u2014") && !html.includes("manifest"), what);
  for (const code of [STX_CODE, BOARD_CODE, DEMO_CODE, TOKEN, LOCK_KEY]) assert.ok(!html.includes(code), what);
};

test("the setting: unset is no gate; names and bare codes; an entry that cannot be read is left out and said without its value; set with nothing usable is shut to everyone", () => {
  assert.deepEqual(accessGateFromEnv(undefined, "X"), { on: false, codes: [], notes: [] });
  assert.deepEqual(accessGateFromEnv("   ", "X"), { on: false, codes: [], notes: [] });
  assert.deepEqual(accessGateFromEnv(` STX:${STX_CODE} , ${BOARD_CODE},, `, "X"), { on: true, codes: [{ name: "stx", code: STX_CODE }, { name: "code-2", code: BOARD_CODE }], notes: [] });
  const mixed = accessGateFromEnv(`stx:${STX_CODE}, a:${BOARD_CODE}, two words:Longer-Code-0001, short:abc, stx:Another-Code-0002, again:${STX_CODE}, c:has:colon-0003`, "X");
  assert.deepEqual(mixed.codes.map((c) => c.name), ["stx"]);
  assert.equal(mixed.notes.length, 6);
  assert.deepEqual(mixed.notes.map((n) => /entry (\d)/.exec(n)?.[1]), ["2", "3", "4", "5", "6", "7"], "each says which entry, by its place");
  for (const value of [STX_CODE, BOARD_CODE, "Longer-Code-0001", "abc", "Another-Code-0002", "colon-0003"]) assert.ok(!mixed.notes.join(" ").includes(value), "a note never carries a code");
  const none = accessGateFromEnv("abc, x:1234567", "MEMBER_APP_ACCESS_CODES");
  assert.deepEqual([none.on, none.codes.length], [true, 0], "the intent was a gate, so it is shut, not open");
  assert.match(none.notes.at(-1) ?? "", /^MEMBER_APP_ACCESS_CODES is set and holds no usable code, so the gate is shut to everyone until one is set$/);
  assert.equal(accessCodeEntered(none, "abc"), null);
  assert.equal(accessCodeEntered(none, ""), null);
});

test("the cookie: sound for thirty days and not after; it is the code's own, so taking a code out ends its sign-ins and no others; the code is not in it", () => {
  const gate = accessGateFromEnv(`stx:${STX_CODE},board:${BOARD_CODE}`, "X");
  const t0 = Date.UTC(2026, 10, 18, 6, 0, 0);
  const c = mintAccessCookie(STX_CODE, t0);
  assert.match(c, /^v1\.\d{13}\.[A-Za-z0-9_-]{43}$/);
  assert.ok(!c.includes(STX_CODE));
  assert.equal(ACCESS_TTL_MS, 30 * DAY);
  assert.equal(accessCodeOfCookie(gate, c, t0)?.name, "stx");
  assert.equal(accessCodeOfCookie(gate, c, t0 + 30 * DAY - 1)?.name, "stx", "the last millisecond of the thirtieth day");
  assert.equal(accessCodeOfCookie(gate, c, t0 + 30 * DAY), null, "ended on its day");
  assert.equal(accessCodeOfCookie(gate, mintAccessCookie(BOARD_CODE, t0), t0)?.name, "board");
  const withoutStx = accessGateFromEnv(`board:${BOARD_CODE}`, "X");
  assert.equal(accessCodeOfCookie(withoutStx, c, t0), null, "the code was taken out of the list");
  assert.equal(accessCodeOfCookie(withoutStx, mintAccessCookie(BOARD_CODE, t0), t0)?.name, "board", "the other code's sign-ins stand");
  assert.equal(accessCodeOfCookie(accessGateFromEnv(undefined, "X"), c, t0), null, "no gate, no code to name");
  const [v, exp, mac] = c.split(".");
  assert.equal(accessCodeOfCookie(gate, `${v}.${Number(exp) + 1}.${mac}`, t0), null, "an expiry moved by one millisecond");
  for (const bad of ["", "v1", `v2.${exp}.${mac}`, `${v}.${exp}`, `${v}.abc.${mac}`, STX_CODE, mintAccessCookie("Some-Other-Code-1", t0)]) assert.equal(accessCodeOfCookie(gate, bad, t0), null, bad);
  assert.equal(accessCodeOfCookie(gate, null, t0), null);
  assert.equal(accessCodeEntered(gate, STX_CODE)?.name, "stx");
  assert.equal(accessCodeEntered(gate, STX_CODE.toLowerCase()), null, "a code is read exactly");
  assert.equal(accessCodeEntered(gate, `${STX_CODE}x`), null);

  // HttpOnly and SameSite always; Secure everywhere but a plain localhost
  assert.equal(accessCookieHeader(c, 2_592_000, { host: "stx.earnandprotect.xyz" }), `${ACCESS_COOKIE}=${c}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax; Secure`);
  assert.equal(accessCookieHeader(c, 2_592_000, { host: "127.0.0.1:8793" }), `${ACCESS_COOKIE}=${c}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax`);
  assert.ok(accessCookieHeader(c, 60, { host: "localhost:8793", "x-forwarded-proto": "https" }).endsWith("; Secure"));

  const tally = accessTally(gate);
  tally.record({ ok: true, name: "stx" }, t0);
  tally.record({ ok: true, name: "stx" }, t0 + 1000);
  tally.record({ ok: false, why: "bad" }, t0);
  assert.deepEqual(tally.summary(), { gate: "on", codes: ["stx", "board"], days: 30, entered: { stx: { times: 2, lastAt: new Date(t0 + 1000).toISOString() } }, refused: 1 });
});

test("where an accepted code goes: a page of this service and nothing else", () => {
  const pages = (p: string): boolean => p === "/" || p === "/app" || p === "/board";
  assert.equal(safeBack("/app?source=home", "/", pages), "/app?source=home");
  assert.equal(safeBack("/board?brand=draftkings&access=bad&token=t", "/", pages), "/board?brand=draftkings", "the page's own line and a token are not carried on");
  for (const bad of [null, undefined, "", "app", "//evil.example/app", "https://evil.example/app", "/\\evil.example", "/app\r\nset-cookie: a=b", "/api/shadow/lock", "/app?confirm=reset", `/app?x=${"y".repeat(600)}`]) assert.equal(safeBack(bad, "/app", pages), "/app", String(bad));
});

test("the page: the mark, one field sent in the body of a form, who to write to; nothing of what is behind it; no script", () => {
  const mark = inlineMark('<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 580 147"><g/></svg>\n');
  assert.equal(mark, '<svg class="mark" role="img" aria-label="Atticus" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 580 147"><g/></svg>');
  const html = renderAccessGateHtml({ product: "Lock in", action: "/app/access", next: '/app?x="><b>', contact: "michael@atticustrade.com", mark });
  assert.equal(wordsOf(html), "Lock in · Atticus Private preview Lock in Open by invitation for now. Enter your access code to continue. Access code Continue No code yet? Write to michael@atticustrade.com . Atticus Trade, Inc.");
  assert.ok(html.includes('<form method="post" action="/app/access">') && html.includes('<input type="hidden" name="next" value="/app?x=&quot;&gt;&lt;b&gt;">'), "the code goes in the body; the way back is escaped");
  assert.ok(html.includes('<input id="code" name="code" type="password"') && html.includes('href="mailto:michael@atticustrade.com"') && html.includes('content="noindex,nofollow"'));
  assert.equal((html.match(/<a /g) ?? []).length, 1, "one link: who to write to");
  saysNothing(html, "the page as drawn");
  assert.ok(wordsOf(renderAccessGateHtml({ product: "Lock in", action: "/access", next: "/", problem: "bad", contact: "a@b.co", mark: "" })).includes("That code was not accepted. Check it and try again."));
  assert.ok(wordsOf(renderAccessGateHtml({ product: "Lock in", action: "/access", next: "/", problem: "wait", contact: "a@b.co", mark: "" })).includes("Too many attempts. Wait a minute and try again."));
});

test("the hosted member page behind a code: the code's page until a right code is entered, then the page as it always was; the session does not count without it; keys, the operator and the venue's callback are not asked", async () => {
  // a browser with no code: the code's page, no session cookie, nothing of the page behind it
  const closed = await get(`${base}/app?source=home`);
  assert.deepEqual([closed.status, closed.headers.get("set-cookie"), closed.headers.get("cache-control"), closed.headers.get("x-robots-tag"), closed.headers.get("x-frame-options")], [401, null, "no-store", "noindex, nofollow", "DENY"]);
  const closedHtml = await closed.text();
  saysNothing(closedHtml, "the member page's gate");
  assert.ok(closedHtml.includes('<svg class="mark" role="img" aria-label="Atticus"'), "the mark is the lockup file, inline");
  assert.ok(closedHtml.includes('action="/app/access"') && closedHtml.includes('name="next" value="/app?source=home"') && closedHtml.includes("mailto:michael@atticustrade.com"));
  assert.equal((await fetch(`${base}/app`, { method: "HEAD" })).status, 401);

  // what stays open: the privacy page (it says the second cookie), the page's files, the public health
  const privacy = await get(`${base}/app/privacy`);
  assert.equal(privacy.status, 200);
  assert.ok((await privacy.text()).includes("While the page is open by invitation, a second HttpOnly cookie, kept 30 days, remembers that this browser entered the access code."));
  assert.equal((await get(`${base}/app/bird.png`)).status, 200);
  const health = await get(`${base}/healthz`);
  assert.equal(health.status, 200);
  assert.ok(!(await health.text()).includes("Harbor"));

  // a wrong code: back to the page with a line, nothing set
  const wrong = await enter(`${base}/app/access`, "Harbor-Finch-4820", "/app?source=home");
  assert.deepEqual([wrong.status, wrong.headers.get("location"), wrong.headers.get("set-cookie")], [303, "/app?source=home&access=bad", null]);
  const again = await get(`${base}/app?source=home&access=bad`);
  const againHtml = await again.text();
  assert.equal(again.status, 401);
  assert.ok(againHtml.includes("That code was not accepted.") && againHtml.includes('name="next" value="/app?source=home"'), "the line, and the way back without it");
  // an entry the setting left out (too short) opens nothing; neither does an empty field
  assert.equal((await enter(`${base}/app/access`, "abc")).headers.get("location"), "/app?access=bad");
  assert.equal((await enter(`${base}/app/access`, "")).headers.get("location"), "/app?access=bad");

  // the right code: the cookie, and on to the page that was asked for and nowhere else
  const right = await enter(`${base}/app/access`, STX_CODE, "/app?source=home");
  assert.deepEqual([right.status, right.headers.get("location")], [303, "/app?source=home"]);
  assert.match(right.headers.get("set-cookie") ?? "", new RegExp(`^${ACCESS_COOKIE}=v1\\.\\d{13}\\.[A-Za-z0-9_-]{43}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax$`));
  const access = cookiePair(right);
  assert.ok(!access.includes(STX_CODE));
  for (const elsewhere of ["https://evil.example/app", "//evil.example", "/api/shadow/reset?confirm=reset", "/holders", "/"]) assert.equal((await enter(`${base}/app/access`, STX_CODE, elsewhere)).headers.get("location"), "/app", elsewhere);
  assert.equal((await enter(`${base}/app/access`, ` ${BOARD_CODE} `)).headers.get("location"), "/app", "the second code opens it too; spaces around it are not part of it");
  assert.deepEqual([(await get(`${base}/app/access`)).status, (await get(`${base}/app/access`)).headers.get("location")], [303, "/app"], "the form's own address, opened, is the page");
  assert.equal((await fetch(`${base}/app/access`, { method: "PUT" })).status, 405);

  // through: the page as it always was, and only now its session cookie
  const open = await get(`${base}/app`, { cookie: access });
  assert.equal(open.status, 200);
  assert.match(open.headers.get("set-cookie") ?? "", /^ael_member=[A-Za-z0-9_-]{43}; /);
  assert.ok((await open.text()).includes("Lock in · STX positions"));
  const member = cookiePair(open);

  // the session without the access cookie does not count, read or write; with it, it does
  const lone = await get(`${base}/api/shadow/member`, { cookie: member });
  assert.deepEqual([lone.status, ((await lone.json()) as { error: string }).error], [401, "access_code_required"]);
  const loneWrite = await fetch(`${base}/api/shadow/member/disconnect`, { method: "POST", headers: { cookie: member, "x-member-app": "1", "content-type": "application/json" }, body: "{}" });
  assert.equal(loneWrite.status, 401);
  const both = await get(`${base}/api/shadow/member`, { cookie: `${member}; ${access}` });
  assert.equal(both.status, 200);
  assert.match(((await both.json()) as { holder: string }).holder, /^m-[0-9a-f]{16}$/);
  // a made-up access cookie is not one
  assert.equal((await get(`${base}/api/shadow/member`, { cookie: `${member}; ${ACCESS_COOKIE}=${mintAccessCookie("Some-Other-Code-1", Date.now())}` })).status, 401);
  assert.equal((await get(`${base}/app`, { cookie: `${ACCESS_COOKIE}=${mintAccessCookie("Some-Other-Code-1", Date.now())}` })).status, 401);

  // not asked for a code: the extension's key, the operator, the venue's callback
  assert.equal((await get(`${base}/api/shadow/member`, { "x-lock-key": LOCK_KEY })).status, 200);
  assert.notEqual((await get(`${base}/api/shadow/member/raw`, { "x-admin-token": TOKEN })).status, 401);
  assert.notEqual((await get(`${base}/api/shadow/member/callback?code=c&state=s`)).status, 401);
  assert.equal((await get(`${base}/api/shadow/member`)).status, 403, "no cookie and no key is refused as it always was");

  // the page's own host: the root is the code's page, and an accepted code goes back to the root
  const rootClosed = await onHost("/");
  assert.equal(rootClosed.status, 401);
  assert.ok(rootClosed.text.includes('name="next" value="/"') && rootClosed.text.includes('action="/app/access"'));
  saysNothing(rootClosed.text, "the gate on the page's own host");
  const form = { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "10.1.0.1" };
  const hostRight = await onHost("/app/access", { method: "POST", headers: form, body: new URLSearchParams({ code: STX_CODE, next: "/" }).toString() });
  assert.deepEqual([hostRight.status, hostRight.location], [303, "/"]);
  assert.ok(hostRight.setCookie.endsWith("; Secure"), "off localhost the cookie is Secure");
  const hostOpen = await onHost("/", { headers: { cookie: hostRight.setCookie.split(";")[0] } });
  assert.ok(hostOpen.status === 200 && hostOpen.text.includes("Lock in · STX positions"));
  assert.equal((await onHost("/privacy")).status, 200);

  // the operator's health view: on, the codes by name, how often each was entered; never a code
  const op = (await (await get(`${base}/healthz`, { "x-admin-token": TOKEN })).text()) as string;
  for (const code of [STX_CODE, BOARD_CODE]) assert.ok(!op.includes(code));
  const seen = /"access":(\{.*?\}),"(host|notes)"/.exec(op);
  assert.ok(seen, op.slice(0, 400));
  const summary = JSON.parse(seen[1]) as { gate: string; codes: string[]; days: number; entered: Record<string, { times: number }>; refused: number; notes: string[] };
  assert.deepEqual([summary.gate, summary.codes, summary.days, summary.entered.stx.times, summary.entered.board.times, summary.refused], ["on", ["stx", "board"], 30, 7, 1, 3]);
  assert.deepEqual(summary.notes, ["MEMBER_APP_ACCESS_CODES: entry 3 is left out; a code is 8 characters or more"]);
});

test("attempts are limited per caller: after eight in a minute even the right code waits, and another caller is not held up", async () => {
  for (let i = 0; i < 8; i += 1) assert.equal((await enter(`${base}/app/access`, "not-the-code", undefined, "10.9.9.9")).headers.get("location"), "/app?access=bad");
  const ninth = await enter(`${base}/app/access`, STX_CODE, undefined, "10.9.9.9");
  assert.deepEqual([ninth.status, ninth.headers.get("location"), ninth.headers.get("set-cookie")], [303, "/app?access=wait", null]);
  assert.ok((await (await get(`${base}/app?access=wait`)).text()).includes("Too many attempts. Wait a minute and try again."));
  assert.equal((await enter(`${base}/app/access`, STX_CODE, undefined, "10.9.9.10")).headers.get("location"), "/app");
});

test("the demo behind a code: every address is the code's page or its JSON; health, the operator's sign-in and the operator's routes answer as they did; a right code goes on to the address asked for", async () => {
  const closed = await get(`${demoBase}/?brand=draftkings&access=bad`);
  assert.equal(closed.status, 401);
  const closedHtml = await closed.text();
  saysNothing(closedHtml, "the demo's gate");
  assert.ok(closedHtml.includes('action="/access"') && closedHtml.includes('name="next" value="/?brand=draftkings"') && closedHtml.includes("That code was not accepted."));
  for (const page of ["/embed", "/board", "/receipts", "/partner", "/onchain", "/media/lockin-live.mp4", "/contact.vcf", "/nothing-here"]) assert.equal((await get(`${demoBase}${page}`)).status, 401, page);
  for (const api of ["/api/showcase", "/api/parlays", "/api/activity", "/api/receipts", "/api/venue-view", "/api/close-quote"]) {
    const r = await get(`${demoBase}${api}`);
    assert.deepEqual([api, r.status, ((await r.json()) as { error: string }).error], [api, 401, "access_code_required"]);
  }
  assert.equal((await fetch(`${demoBase}/api/metrics`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);

  // not asked: the host's health check, the operator's sign-in, the operator's own routes, the operator by header anywhere
  const health = await get(`${demoBase}/healthz`);
  assert.notEqual(health.status, 401);
  const healthBody = (await health.json()) as { accessCode: string };
  assert.equal(healthBody.accessCode, "required");
  assert.ok(!JSON.stringify(healthBody).includes(DEMO_CODE));
  assert.equal((await get(`${demoBase}/operator`)).status, 200);
  assert.equal((await get(`${demoBase}/api/admin/funnel`)).status, 403, "the operator's route keeps its own refusal");
  assert.equal((await get(`${demoBase}/api/admin/funnel`, { "x-admin-token": TOKEN })).status, 200);
  assert.notEqual((await get(`${demoBase}/contact.vcf`, { "x-admin-token": TOKEN })).status, 401);

  // a wrong code, then the right one: on to the address that was asked for, and only a page of this service
  assert.equal((await enter(`${demoBase}/access`, STX_CODE, "/?brand=draftkings")).headers.get("location"), "/?brand=draftkings&access=bad", "the member page's code is not the demo's");
  const right = await enter(`${demoBase}/access`, DEMO_CODE, "/?brand=draftkings");
  assert.deepEqual([right.status, right.headers.get("location")], [303, "/?brand=draftkings"]);
  const access = cookiePair(right);
  assert.match(access, new RegExp(`^${ACCESS_COOKIE}=v1\\.`));
  for (const elsewhere of ["https://evil.example/", "//evil.example", "/api/admin/reset?confirm=reset", "/api/showcase", "/operator", "/access"]) assert.equal((await enter(`${demoBase}/access`, DEMO_CODE, elsewhere)).headers.get("location"), "/", elsewhere);
  assert.deepEqual([(await get(`${demoBase}/access`)).status, (await get(`${demoBase}/access`)).headers.get("location")], [303, "/"]);

  const open = await get(`${demoBase}/?brand=draftkings`, { cookie: access });
  assert.equal(open.status, 200);
  assert.ok(!(await open.text()).includes("Private preview"));
  assert.notEqual((await get(`${demoBase}/contact.vcf`, { cookie: access })).status, 401);
  // the two services' codes are their own: the member page's cookie does not open the demo
  assert.equal((await get(`${demoBase}/`, { cookie: `${ACCESS_COOKIE}=${mintAccessCookie(STX_CODE, Date.now())}` })).status, 401);
});
