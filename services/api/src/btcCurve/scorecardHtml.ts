/**
 * The edge scorecard as a page: scorecard.ts in words and tables. Server-rendered, no script.
 * While the card is being read the page says how far the read is and refreshes itself.
 */

import { pageLinksHtml, type PageLink } from "./pageLinks";
import type { RoutingRead, ScorePath, ScoreRow, ScorecardData, ScorecardView } from "./scorecard";

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const count = (n: number): string => n.toLocaleString("en-US");

/** Milli-cents as dollars and cents, rounded down (a loss is rounded away from zero): never better than the figure it stands for. */
export function usd(mc: number): string {
  const cents = Math.floor(mc / 1000);
  const a = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}$${Math.floor(a / 100).toLocaleString("en-US")}.${String(a % 100).padStart(2, "0")}`;
}

const share = (x: number | null): string => (x === null ? "none known" : `${(x * 100).toFixed(1)}%`);

function when(lagSec: number): string {
  if (lagSec === 0) return "At once (upper bound, nobody achieves it)";
  if (lagSec % 60 === 0) return `${lagSec / 60} minute${lagSec === 60 ? "" : "s"} later`;
  return `${lagSec} seconds later`;
}

function every(sec: number): string {
  return sec % 60 === 0 ? (sec === 60 ? "once a minute" : `every ${sec / 60} minutes`) : `every ${sec} seconds`;
}

function span(p: ScorePath): string {
  if (p.hoursCovered === null) return "under an hour of stored books";
  return p.hoursCovered >= 48 ? `${(p.hoursCovered / 24).toFixed(1)} days of stored books` : `${p.hoursCovered.toFixed(1)} hours of stored books`;
}

function rowHtml(r: ScoreRow): string {
  const sent = r.lagSec === 0 ? "the same" : `${usd(r.sentAnywayMc)}${r.sentAnywayNotPriced ? ` <span class="q">(${count(r.sentAnywayNotPriced)} not priced)</span>` : ""}`;
  return `<tr><th>${esc(when(r.lagSec))}</th><td>${count(r.captured)}</td><td>${count(r.gone)}</td><td>${count(r.unknown)}</td><td>${share(r.survivedShare)}</td><td>${usd(r.capturedMc)}</td><td>${usd(r.capturedAtBookMc)}</td><td>${r.largestAtBookMc === null ? "none" : usd(r.largestAtBookMc)}</td><td>${sent}</td></tr>`;
}

function pathHtml(p: ScorePath): string {
  if (p.error) return `<section><h2>${esc(p.name)}</h2><p class="warn">This path could not be read: ${esc(p.error)}. No figure is shown for it.</p></section>`;
  const rate = p.signalsPerDay === null ? "Too little stored yet to give a rate a day." : `About <b>${count(p.signalsPerDay)}</b> a day.`;
  const head = `<p class="lead"><b>${count(p.signals)}</b> signals in ${esc(span(p))} (${count(p.stored)} readings, stored ${esc(every(p.everySec))}). ${rate}</p>`;
  const none = p.stored === 0 ? `<p class="warn">No stored books were found for these days.</p>` : "";
  const table = p.rows.length
    ? `<table><thead><tr><th>If the orders arrive</th><th>Still there</th><th>Gone</th><th>Not known</th><th>Still there, of those known</th><th>Dollars at ${count(p.sizeContracts)} contracts a trade</th><th>Dollars at the size on the book</th><th>Largest single trade in that</th><th>Sent anyway, at ${count(p.sizeContracts)} contracts</th></tr></thead><tbody>${p.rows.map(rowHtml).join("")}</tbody></table>`
    : "";
  const shown = p.signals ? `<p class="q">What the signal readings showed, before any delay: ${usd(p.shownMc)} at ${count(p.sizeContracts)} contracts a trade, ${usd(p.shownAtBookMc)} at the size on the book.</p>` : "";
  const notes = p.notes.length ? `<p class="q">${p.notes.map(esc).join(" ")}</p>` : "";
  const limits = p.assumptions.length ? `<details><summary>What this replay does not model</summary><ul>${p.assumptions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul></details>` : "";
  return `<section><h2>${esc(p.name)}</h2><p>${esc(p.what)}</p><p class="q">${esc(p.rule)}</p>${head}${none}${table}${shown}${notes}${limits}</section>`;
}

function routingHtml(r: RoutingRead | null): string {
  if (!r) return "";
  const pct = r.readings ? `${((r.awayFromKalshi / r.readings) * 100).toFixed(1)}%` : "none";
  const saving = r.meanSavingCents === null ? "" : ` Where Kalshi also quoted, the other venue was cheaper by a mean of <b>${r.meanSavingCents.toFixed(2)}¢</b> per $1 after fees.`;
  const hours = r.windowHours ? `the last ${r.windowHours} hours` : "the window kept in memory";
  return `<section><h2>A better price on the other side of a game</h2><p>Measured another way: this is the price of one order, not a pair, so no delay is replayed. Over ${esc(hours)} (${count(r.snapshots)} snapshots), a venue other than Kalshi had the cheapest price on <b>${count(r.awayFromKalshi)}</b> of ${count(r.readings)} readings (${pct}). A reading is one side of one game in one snapshot where two or more venues quoted the other side.${saving}</p></section>`;
}

function readyHtml(card: ScorecardData, ageSec: number, refreshing: boolean): string {
  const age = ageSec < 90 ? "just now" : `${Math.round(ageSec / 60)} minutes ago`;
  const again = refreshing ? " A new read is running; reload in a minute for it." : "";
  const not = card.notCounted.length ? `<section><h2>Not counted here</h2><p>These have no replay behind them, so they carry no figure on this page.</p><ul>${card.notCounted.map((n) => `<li><b>${esc(n.name)}.</b> ${esc(n.status)}</li>`).join("")}</ul></section>` : "";
  return `<p class="sub">What the stored public books showed, replayed after fees, over the last ${card.days} UTC day${card.days === 1 ? "" : "s"} (${esc(card.fromDay)} to ${esc(card.toDay)}). Paper only: no order was sent. Read ${esc(age)}, in ${Math.round(card.tookMs / 1000)} seconds.${again}</p>
<p class="sub">How to read a row: a signal is the first stored reading that shows the trade. "Still there" is what a trader arriving that much later would still have found, after fees. "Not known" is never counted as there or gone. "Sent anyway" is the same orders sent at market whether or not the price was still there.</p>
${card.paths.map(pathHtml).join("")}${routingHtml(card.routing)}${not}`;
}

export function renderScorecardHtml(view: ScorecardView, opts: { links?: PageLink[] } = {}): string {
  const body =
    view.state === "ready"
      ? readyHtml(view.card, view.ageSec, view.refreshing)
      : view.state === "reading"
        ? `<p class="sub">Reading the stored books for the last ${view.days} UTC day${view.days === 1 ? "" : "s"}. This takes a minute or two the first time. ${esc(view.progress)}</p><p class="sub">This page refreshes itself.</p>`
        : `<p class="warn">The scorecard could not be read: ${esc(view.error)}</p>`;
  const refresh = view.state === "reading" ? `<meta http-equiv="refresh" content="5">` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">${refresh}<title>Edge scorecard</title>
<style>
body{font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;color:#111827;margin:0;padding:24px;max-width:1180px}
h1{font-size:22px;margin:0 0 6px}h2{font-size:17px;margin:26px 0 6px}
.sub,.q{color:#4b5563;font-size:13px}.lead{font-size:15px}.warn{color:#b45309}
table{border-collapse:collapse;width:100%;margin:8px 0;font-size:13px}
th,td{border-bottom:1px solid #e5e7eb;padding:6px 8px;text-align:right;vertical-align:top}
thead th{color:#4b5563;font-weight:600}th:first-child{text-align:left}
details{margin:6px 0;font-size:13px;color:#4b5563}li{margin:3px 0}
</style></head><body>${pageLinksHtml(opts.links, "Scorecard")}<h1>Edge scorecard</h1>${body}</body></html>`;
}
