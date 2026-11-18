/**
 * THE ACCESS CODE: a service that is not open to everyone yet.
 *
 * With a code set, a visitor who has not entered one sees one page: the company's mark, a
 * sentence, one field and who to write to. It says nothing about what is behind it. A right
 * code sets a cookie on that browser and the visitor goes on to the address they asked for.
 * With no code set there is no gate and nothing here runs.
 *
 * THE CODES. One setting, a comma-separated list. An entry is `name:code` or a bare `code`:
 *
 *   stx:Harbor-Finch-4821, board:Quiet-Meadow-7730
 *
 * A name (2 to 24 of a-z 0-9 _ -) says who the code was given to. It is what the service's
 * log and the operator's health view show when that code is used, so a code can be told apart
 * and withdrawn on its own. The code itself is never logged, never on a page and never in an
 * address. A code is 8 characters or more and holds no comma and no colon. An entry that
 * cannot be read is left out and said in the notes (never its value). A setting that is
 * present and holds no usable code keeps the gate shut to everyone: the intent was a gate.
 *
 * THE COOKIE. HttpOnly, Secure off localhost, SameSite=Lax, Path=/, 30 days. Its value is
 * `v1.<expiry>.<mac>`: the expiry in milliseconds and an HMAC of it under a key derived from
 * the code that was entered. Nothing is stored on the service, so a restart signs nobody out;
 * taking a code out of the list signs out every browser that came in with it, and nobody else.
 *
 * ATTEMPTS are limited by the caller (per caller and across all callers); compares take the
 * same time wherever two values differ. A wrong code and too many attempts both go back to
 * the same page with a line saying which.
 */

import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { cookieFromHeader, readFormBody, safeEqual } from "./operatorSession";

export const ACCESS_COOKIE = "atticus_access";
export const ACCESS_DAYS = 30;
export const ACCESS_TTL_MS = ACCESS_DAYS * 86_400_000;
export const ACCESS_MIN_LENGTH = 8;
export const ACCESS_CONTACT_DEFAULT = "michael@atticustrade.com";

const NAME_RE = /^[a-z0-9][a-z0-9_-]{1,23}$/;

export interface AccessCode {
  name: string;
  code: string;
}

export interface AccessGate {
  on: boolean;
  codes: AccessCode[];
  /** what was left out of the setting and why; never a value */
  notes: string[];
}

export function accessGateFromEnv(raw: string | undefined, envName: string): AccessGate {
  const text = (raw ?? "").trim();
  if (!text) return { on: false, codes: [], notes: [] };
  const notes: string[] = [];
  const codes: AccessCode[] = [];
  let n = 0;
  for (const part of text.split(",")) {
    const entry = part.trim();
    if (!entry) continue;
    n += 1;
    const colon = entry.indexOf(":");
    const name = colon >= 0 ? entry.slice(0, colon).trim().toLowerCase() : `code-${n}`;
    const code = colon >= 0 ? entry.slice(colon + 1).trim() : entry;
    if (!NAME_RE.test(name)) notes.push(`${envName}: entry ${n} is left out; the name before the colon has to be 2 to 24 of a-z 0-9 _ -`);
    else if (code.includes(":")) notes.push(`${envName}: entry ${n} is left out; a code holds no colon`);
    else if (code.length < ACCESS_MIN_LENGTH) notes.push(`${envName}: entry ${n} is left out; a code is ${ACCESS_MIN_LENGTH} characters or more`);
    else if (codes.some((c) => c.name === name)) notes.push(`${envName}: entry ${n} is left out; its name is already used by an earlier entry`);
    else if (codes.some((c) => safeEqual(c.code, code))) notes.push(`${envName}: entry ${n} is left out; its code is the same as an earlier entry's`);
    else codes.push({ name, code });
  }
  if (codes.length === 0) notes.push(`${envName} is set and holds no usable code, so the gate is shut to everyone until one is set`);
  return { on: true, codes, notes };
}

const macKey = (code: string): Buffer => createHash("sha256").update(`atticus-access-v1:${code}`, "utf8").digest();
const macOf = (code: string, body: string): string => createHmac("sha256", macKey(code)).update(body, "utf8").digest("base64url");

export function mintAccessCookie(code: string, nowMs: number, ttlMs: number = ACCESS_TTL_MS): string {
  const body = `v1.${Math.floor(nowMs + ttlMs)}`;
  return `${body}.${macOf(code, body)}`;
}

/** The code a cookie was minted under, when it is still in the list and the cookie has not run out. */
export function accessCodeOfCookie(gate: AccessGate, value: string | null, nowMs: number): AccessCode | null {
  if (!gate.on || !value) return null;
  const m = /^(v1\.(\d{10,16}))\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!m || !(Number(m[2]) > nowMs)) return null;
  let found: AccessCode | null = null;
  for (const c of gate.codes) if (safeEqual(macOf(c.code, m[1]), m[3])) found = found ?? c;
  return found;
}

/** Null when the gate is on and this browser has not come through it. With the gate off nobody is asked. */
export function accessGranted(gate: AccessGate, headers: IncomingHttpHeaders, nowMs: number): AccessCode | null {
  return accessCodeOfCookie(gate, cookieFromHeader(headers.cookie, ACCESS_COOKIE), nowMs);
}

export function accessCodeEntered(gate: AccessGate, sent: string): AccessCode | null {
  let found: AccessCode | null = null;
  if (!sent) return null;
  for (const c of gate.codes) if (safeEqual(c.code, sent)) found = found ?? c;
  return found;
}

const hostOf = (headers: IncomingHttpHeaders): string => String(headers.host ?? "").trim().toLowerCase();
const isLocalHost = (host: string): boolean => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);

export function accessCookieHeader(value: string, maxAgeS: number, headers: IncomingHttpHeaders): string {
  const secure = isLocalHost(hostOf(headers)) && String(headers["x-forwarded-proto"] ?? "").toLowerCase() !== "https" ? "" : "; Secure";
  return `${ACCESS_COOKIE}=${value}; Path=/; Max-Age=${Math.max(0, Math.floor(maxAgeS))}; HttpOnly; SameSite=Lax${secure}`;
}

/**
 * Where the browser goes once the code is accepted: a page on this service and nothing else.
 * `next` arrives in a form anyone can write, so it is never another site, never an address that
 * changes something, and only a path the service says is one of its pages.
 */
export function safeBack(next: string | null | undefined, fallback: string, allowed: (pathname: string) => boolean): string {
  const n = (next ?? "").trim();
  if (!n.startsWith("/") || n.startsWith("//") || n.includes("\\") || /[\r\n]/.test(n) || n.length > 600) return fallback;
  try {
    const u = new URL(n, "https://self.invalid");
    if (u.host !== "self.invalid" || u.pathname.startsWith("//") || u.searchParams.has("confirm") || !allowed(u.pathname)) return fallback;
    u.searchParams.delete("access");
    u.searchParams.delete("token");
    return `${u.pathname}${u.search}`;
  } catch {
    return fallback;
  }
}

export type AccessProblem = "bad" | "wait";

const withProblem = (next: string, problem: AccessProblem): string => `${next}${next.includes("?") ? "&" : "?"}access=${problem}`;

const esc = (s: string): string => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] as string);

/** The lockup file as it sits in scripts/assets, made ready to sit inside a page. */
export function inlineMark(svgFile: string): string {
  const svg = svgFile.replace(/^\s*<\?xml[^>]*\?>\s*/, "").trim();
  return svg.replace(/^<svg\b/, '<svg class="mark" role="img" aria-label="Atticus"');
}

/** The mark read from its file once, at start. A file that cannot be read leaves the page without a mark, not the service without a page. */
export function readMark(path: string): string {
  try {
    const svg = readFileSync(path, "utf8");
    return /<svg\b/.test(svg) ? inlineMark(svg) : "";
  } catch {
    return "";
  }
}

export interface AccessPageInput {
  /** what is behind the gate, as the visitor knows it */
  product: string;
  /** the path the form posts to */
  action: string;
  next: string;
  problem?: AccessProblem | null;
  contact: string;
  /** the company's mark, inline (inlineMark) */
  mark: string;
}

export function renderAccessGateHtml(input: AccessPageInput): string {
  const mail = esc(input.contact);
  const problem =
    input.problem === "bad"
      ? `<p class="bad" role="alert">That code was not accepted. Check it and try again.</p>`
      : input.problem === "wait"
        ? `<p class="bad" role="alert">Too many attempts. Wait a minute and try again.</p>`
        : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><meta name="theme-color" content="#0b0f14">
<link rel="icon" href="data:,">
<title>${esc(input.product)} · Atticus</title>
<style>
*{box-sizing:border-box}html,body{height:100%}
body{margin:0;display:flex;align-items:center;justify-content:center;padding:24px;background:#0b0f14;color:#e5e7eb;font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:440px;text-align:center;background:#111722;border:1px solid #1f2937;border-radius:14px;padding:44px 32px 30px}
.mark{display:block;width:200px;max-width:66%;height:auto;margin:0 auto 28px}
.tag{display:inline-block;margin:0 0 12px;padding:3px 11px;border:1px solid rgba(217,171,1,.45);border-radius:999px;color:#d9ab01;font-size:11.5px;font-weight:600;letter-spacing:.09em;text-transform:uppercase}
h1{font-size:22px;font-weight:600;letter-spacing:-.01em;margin:0 0 8px;color:#f9fafb}
p{margin:0;color:#9ca3af}
form{margin:26px 0 0;text-align:left}
label{display:block;margin:0 0 7px;font-size:13px;font-weight:500;color:#9ca3af}
input{display:block;width:100%;height:48px;padding:0 14px;border-radius:10px;border:1px solid #2b3545;background:#0b0f14;color:#f9fafb;font:inherit;font-size:16px;letter-spacing:.02em}
input:focus{outline:2px solid #d9ab01;outline-offset:1px;border-color:transparent}
button{display:block;width:100%;height:48px;margin:14px 0 0;border:0;border-radius:10px;background:#d9ab01;color:#14110a;font:inherit;font-weight:650;cursor:pointer}
button:hover{background:#e6b90f}button:focus-visible{outline:2px solid #f9fafb;outline-offset:2px}
.bad{margin:22px 0 -8px;padding:10px 12px;border:1px solid rgba(248,113,113,.45);border-radius:10px;background:rgba(248,113,113,.07);color:#fca5a5;font-size:14px;text-align:left}
.ask{margin:22px 0 0;font-size:14px}
a{color:#d9ab01;text-decoration:none;font-weight:600;white-space:nowrap}a:hover{text-decoration:underline}
footer{margin-top:26px;padding-top:16px;border-top:1px solid #1f2937;font-size:12px;color:#6b7280}
@media (max-width:420px){main{padding:36px 22px 26px}}
</style></head><body><main>
${input.mark}
<div class="tag">Private preview</div>
<h1>${esc(input.product)}</h1>
<p>Open by invitation for now. Enter your access code to continue.</p>
${problem}<form method="post" action="${esc(input.action)}">
<input type="hidden" name="next" value="${esc(input.next)}">
<label for="code">Access code</label>
<input id="code" name="code" type="password" autocomplete="current-password" autocapitalize="none" autocorrect="off" spellcheck="false" autofocus required>
<button type="submit">Continue</button>
</form>
<p class="ask">No code yet? Write to <a href="mailto:${mail}">${mail}</a>.</p>
<footer>Atticus Trade, Inc.</footer>
</main></body></html>`;
}

const PAGE_HEADERS = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "x-frame-options": "DENY" };

export interface AccessResult {
  ok: boolean;
  /** the name of the code that was accepted */
  name?: string;
  why?: AccessProblem;
}

export interface AccessDeps {
  gate: AccessGate;
  product: string;
  /** the path of the form's POST on this service */
  action: string;
  /** where an accepted code goes when the form names no page of this service */
  fallback: string;
  /** which paths are pages of this service a visitor may be sent on to */
  allowedNext: (pathname: string) => boolean;
  contact: string;
  mark: string;
  /** false when this caller has made too many attempts lately */
  allowAttempt: (key: string, nowMs: number) => boolean;
  /** told of every attempt: the name of an accepted code, or why one was refused; never a code */
  onResult?: (r: AccessResult, nowMs: number) => void;
  nowMs?: () => number;
}

/** A request that is asked for the code: a page gets the page (401), anything else the same in JSON. */
export function answerAccessRequired(req: IncomingMessage, res: ServerResponse, url: URL, deps: AccessDeps, page: boolean): void {
  const method = (req.method ?? "GET").toUpperCase();
  if (!page || !(method === "GET" || method === "HEAD")) {
    res.writeHead(401, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ ok: false, error: "access_code_required", message: `This is open by invitation for now. To ask for an access code, write to ${deps.contact}.` }));
    return;
  }
  const asked = url.searchParams.get("access");
  res.writeHead(401, PAGE_HEADERS);
  res.end(
    method === "HEAD"
      ? undefined
      : renderAccessGateHtml({ product: deps.product, action: deps.action, next: safeBack(`${url.pathname}${url.search}`, deps.fallback, deps.allowedNext), problem: asked === "bad" || asked === "wait" ? asked : null, contact: deps.contact, mark: deps.mark }),
  );
}

/** The form's own path: a right code sets the cookie and goes on; anything else goes back to the page with a line. */
export async function handleAccessForm(req: IncomingMessage, res: ServerResponse, deps: AccessDeps): Promise<void> {
  const now = (deps.nowMs ?? Date.now)();
  const method = (req.method ?? "GET").toUpperCase();
  const go = (location: string, extra: Record<string, string> = {}): void => {
    res.writeHead(303, { location, "cache-control": "no-store", "referrer-policy": "no-referrer", ...extra });
    res.end();
  };
  if (method === "GET" || method === "HEAD") return go(deps.fallback);
  if (method !== "POST") {
    res.writeHead(405, { allow: "GET, POST", "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "method_not_allowed" }));
    return;
  }
  const who = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.socket.remoteAddress || "unknown";
  const form = await readFormBody(req);
  const next = safeBack(form.get("next"), deps.fallback, deps.allowedNext);
  if (!deps.allowAttempt(who, now)) {
    deps.onResult?.({ ok: false, why: "wait" }, now);
    return go(withProblem(next, "wait"));
  }
  const entered = accessCodeEntered(deps.gate, (form.get("code") ?? "").trim());
  if (!entered) {
    deps.onResult?.({ ok: false, why: "bad" }, now);
    return go(withProblem(next, "bad"));
  }
  deps.onResult?.({ ok: true, name: entered.name }, now);
  go(next, { "set-cookie": accessCookieHeader(mintAccessCookie(entered.code, now), ACCESS_TTL_MS / 1000, req.headers) });
}

/** How often each code has been used since the service started, and when last: names and counts, never a code. */
export function accessTally(gate: AccessGate): { record: (r: AccessResult, nowMs: number) => void; summary: () => { gate: "on" | "off"; codes: string[]; days: number; entered: Record<string, { times: number; lastAt: string }>; refused: number; notes?: string[] } } {
  const entered = new Map<string, { times: number; lastMs: number }>();
  let refused = 0;
  return {
    record: (r, nowMs) => {
      if (!r.ok || !r.name) {
        refused += 1;
        return;
      }
      entered.set(r.name, { times: (entered.get(r.name)?.times ?? 0) + 1, lastMs: nowMs });
    },
    summary: () => ({
      gate: gate.on ? "on" : "off",
      codes: gate.codes.map((c) => c.name),
      days: ACCESS_DAYS,
      entered: Object.fromEntries([...entered].map(([name, v]) => [name, { times: v.times, lastAt: new Date(v.lastMs).toISOString() }])),
      refused,
      ...(gate.notes.length ? { notes: gate.notes } : {}),
    }),
  };
}
