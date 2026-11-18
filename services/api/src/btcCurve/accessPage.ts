/**
 * What a visitor sees on this service's own pages when the link they hold no longer opens them:
 * the company's mark, one sentence, and who to write to. It says nothing about what is behind
 * the link, and it is the same for every key that does not match, so it tells nobody whether a
 * key was ever good.
 *
 * Only this service's own paths answer this way (the report, its JSON, and the pages mounted
 * under it). Any other path stays the plain 404 it was, so a path that belongs to a page with a
 * key of its own reads exactly like a path that does not exist.
 */

import { atticusMarkSvg } from "./atticusMark";

export const ACCESS_CONTACT = "michael@atticustrade.com";


const esc = (s: string): string => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] as string);

export interface AccessAnswer {
  status: number;
  type: "text/html" | "application/json";
  body: string;
}

const WORDS = {
  expired: { title: "Access link expired", line: "This access link is no longer active. For a new link, please contact" },
  required: { title: "Access link required", line: "This page opens with an access link. To request one, please contact" },
} as const;

export function renderAccessHtml(kind: keyof typeof WORDS): string {
  const w = WORDS[kind];
  const mail = esc(ACCESS_CONTACT);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">
<title>${esc(w.title)} · Atticus</title>
<style>
*{box-sizing:border-box}html,body{height:100%}
body{margin:0;display:flex;align-items:center;justify-content:center;padding:24px;background:#0b0f14;color:#e5e7eb;font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:460px;text-align:center;background:#111722;border:1px solid #1f2937;border-radius:14px;padding:44px 32px 36px}
.mark{display:block;width:210px;max-width:70%;height:auto;margin:0 auto 30px}
h1{font-size:21px;font-weight:600;letter-spacing:-.01em;margin:0 0 10px;color:#f9fafb}
p{margin:0;color:#9ca3af}
a{color:#d9ab01;text-decoration:none;font-weight:600;white-space:nowrap}a:hover{text-decoration:underline}
footer{margin-top:30px;padding-top:18px;border-top:1px solid #1f2937;font-size:12px;color:#6b7280}
</style></head><body><main>
${atticusMarkSvg()}
<h1>${esc(w.title)}</h1>
<p>${esc(w.line)} <a href="mailto:${mail}">${mail}</a>.</p>
<footer>Atticus Trade, Inc.</footer>
</main></body></html>`;
}

/**
 * The answer for a request whose key did not open the service. `bases` are the service's own
 * paths: "/" is the report itself, anything else covers that path and everything under it.
 * Null for any other path: the caller answers its plain 404.
 */
export function accessAnswer(pathname: string, presentedKey: boolean, bases: readonly string[]): AccessAnswer | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (!bases.some((b) => (b === "/" ? path === "/" : path === b || path.startsWith(`${b}/`)))) return null;
  const kind = presentedKey ? "expired" : "required";
  // a program reading the JSON gets the same sentence in a shape it can log
  if (/\/api(\/|$)/.test(path)) {
    return { status: 401, type: "application/json", body: JSON.stringify({ ok: false, error: `access_link_${kind}`, message: `${WORDS[kind].line} ${ACCESS_CONTACT}.` }) };
  }
  return { status: 401, type: "text/html", body: renderAccessHtml(kind) };
}
