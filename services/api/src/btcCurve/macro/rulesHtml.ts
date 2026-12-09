/**
 * The rule sheet as a page: one sheet for each kind of contract read here, made to be printed
 * and marked up.
 *
 * Each sheet says what the contract is and settles on, which future its table is laid out
 * against, what offsets it, when this service gives no fair price for it (the feed's own
 * terms, rules.ts), and the platform's own stop numbers. A stop number that has not been given
 * is a blank line to write on. None is filled in here with a figure nobody wrote.
 *
 * It carries nothing of how a fair price is made: the same reader as the feed (feed.ts).
 */

import { ASSETS, type AssetSpec, type SeriesSpec } from "./contracts";
import type { MacroReport } from "./report";
import { KillBook, STANDING_RULES, killWords } from "./rules";
import { sheetWords, type SheetAsk } from "./sheet";
import type { Tenor } from "./types";

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

const KIND: Record<Tenor, { name: string; what: string }> = {
  fifteen: { name: "15 minutes", what: "One contract a quarter hour in New York trading hours. It opens with its level fixed (where the market stood at that moment) and pays when the market is at or above that level a quarter hour later." },
  hourly: { name: "Hourly", what: "A ladder of levels for the value on the hour." },
  daily: { name: "Daily", what: "A ladder of levels or brackets for the value at the day's close." },
  weekly: { name: "Weekly", what: "A ladder of levels or brackets for the value at the week's close." },
  monthly: { name: "Monthly", what: "A ladder of levels or brackets for the value at the month's close." },
  yearly: { name: "Year-end", what: "A ladder of brackets for the value at the year's close." },
};

/** The future a market's table is laid out against, in words. */
function futureWords(a: AssetSpec): string {
  const r = a.reference;
  if (r.kind === "index") return `${r.futuresName}, the nearest quarterly month`;
  if (r.kind === "measured") return `${r.name}, the active month`;
  return `${r.name}, the month each contract's own rule names`;
}

const NY_TIME = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** What the latest reading has of one series, in a sentence. */
function nowWords(d: MacroReport | null, a: AssetSpec, s: SeriesSpec): string {
  if (!d) return "No reading yet.";
  const ladders = d.assets.find((x) => x.id === a.id)?.ladders.filter((l) => l.series === s.ticker) ?? [];
  if (!ladders.length) return "No ladder of this kind is open on this reading.";
  const graded = ladders.filter((l) => l.notGraded === null && l.noFair === null && l.rows.some((r) => r.fair));
  const scores = graded.flatMap((l) => (l.score === null ? [] : [l.score]));
  const next = ladders.reduce((x, l) => (Date.parse(l.settlesAt) < Date.parse(x.settlesAt) ? l : x), ladders[0]);
  return `${ladders.length} open, ${graded.length} graded. The next settles ${NY_TIME.format(new Date(next.settlesAt))} New York. ${scores.length ? `Cleanest contract scores ${Math.max(...scores)} out of 100.` : "No contract is scored on this reading."}`;
}

const BLANK = '<span class="blank"></span>';

function sheetOf(d: MacroReport | null, a: AssetSpec, s: SeriesSpec, book: KillBook): string {
  const { kill, set } = book.of(a.id, s.tenor, s.ticker);
  // the words are escaped with a mark where a blank goes, then the mark becomes the line to write on
  const w = killWords(kill, "\u0000");
  const line = (text: string): string => esc(text).split("\u0000").join(BLANK);
  return `<section class="sheet">
<h2>${esc(a.name)}, ${esc(KIND[s.tenor].name.toLowerCase())} <small>Kalshi series ${esc(s.ticker)}</small></h2>
<dl>
<dt>The contract</dt><dd>${esc(KIND[s.tenor].what)}</dd>
<dt>Settles on</dt><dd>${esc(a.settlesOn)}</dd>
<dt>Table against</dt><dd>${esc(futureWords(a))}. Your own live price of it is what the table is read with.</dd>
<dt>Offset</dt><dd>${esc(a.offset.name)}: ${esc(a.offset.per)}. The table gives the number to hold against 1,000 contracts at each futures price.</dd>
<dt>On this reading</dt><dd>${esc(nowWords(d, a, s))}</dd>
</dl>
<h3>When there is no fair price</h3>
<ol>${STANDING_RULES.map((r) => `<li>${esc(r)}</li>`).join("")}</ol>
<h3>Your stop numbers <small>${set ? "as given" : "not given yet: write them in"}</small></h3>
<ol class="kill">
<li>${line(w.jump)}</li>
<li>${line(w.levels)}</li>
<li>${line(w.pulls)}${kill.pulls ? "" : " <small>(the resting order, the offsetting future, or both)</small>"}</li>
<li>Notes: ${w.note ? esc(w.note) : '<span class="blank wide"></span>'}</li>
</ol>
<p class="sign">Marked up by <span class="blank"></span> on <span class="blank"></span></p>
</section>`;
}

/**
 * Every kind of contract read here, one sheet each. `d` is the latest reading, for the one
 * line that says what is open now; the sheets are the same without it.
 */
export function renderRulesHtml(d: MacroReport | null, book: KillBook, opts: { sheet: SheetAsk; feedBase?: string }): string {
  const sheets = ASSETS.flatMap((a) => a.series.map((s) => sheetOf(d, a, s, book)));
  const call = opts.feedBase ? `<code>GET ${esc(opts.feedBase)}/indexes/sheet</code>` : "the sheet call of the feed";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Rule sheets</title>
<style>
:root{--ink:#111;--dim:#6b7280;--line:#e5e7eb;--k:#0a66c2}
*{box-sizing:border-box}body{margin:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;color:var(--ink);background:#fff}
main{max-width:820px;margin:0 auto;padding:14px 16px 40px}h1{font-size:18px;margin:0 0 6px;letter-spacing:-.01em}.lead{margin:0 0 6px;font-size:13px;color:var(--dim)}
.sheet{border:1px solid var(--line);border-radius:8px;padding:16px 18px;margin:16px 0 0}
h2{font-size:16px;margin:0 0 10px}h3{font-size:13px;margin:16px 0 6px}small{font-weight:400;font-size:12px;color:var(--dim);margin-left:6px}
dl{display:grid;grid-template-columns:120px 1fr;gap:6px 14px;margin:0;font-size:13px}dt{color:var(--dim)}dd{margin:0}
ol{margin:0;padding-left:20px;font-size:13px}li{margin:0 0 4px}ol.kill li{margin-bottom:10px}
.blank{display:inline-block;min-width:90px;border-bottom:1px solid var(--ink);height:1em;vertical-align:baseline;margin:0 3px}.blank.wide{min-width:60%}
.sign{margin:18px 0 0;font-size:13px;color:var(--dim)}code{font-size:12px}
@media print{html,body{background:#fff!important;color:#000!important}main{max-width:none;padding:0}.bx-top,.bx-rule,.bx-foot,.noprint{display:none!important}.sheet{border:0;padding:0;margin:0;break-after:page;color:#000}.sheet *{color:#000!important}.blank{border-bottom-color:#000}h2{font-size:18px}dl,ol{font-size:12pt}}
</style></head><body><main>
<h1>Rule sheets</h1>
<p class="lead">One sheet for each kind of contract read here: what it is, what its table is read against, when there is no fair price, and your own stop numbers. A stop number that has not been given is a blank line. Printed, each sheet is its own page.</p>
<p class="lead noprint">The same stop numbers travel with every contract on ${call} (${opts.sheet.contracts} contracts, ${opts.sheet.rows} entries each, from ${esc(sheetWords(opts.sheet))}, unless the call asks otherwise). Nothing on this page places or pulls an order.</p>
${sheets.join("\n")}
</main></body></html>`;
}
