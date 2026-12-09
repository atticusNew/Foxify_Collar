/**
 * The edge scorecard as a page: scorecard.ts in words and tables. Server-rendered, no script.
 * While the card is being read the page says how far the read is and refreshes itself.
 */

import { pageLinksHtml, type PageLink } from "./pageLinks";
import { FEW_LADDERS, KALSHI_TIGHT_CENTS, verdictOf, type FlaggedCut, type GradeCut, type IndexGrade } from "./macro/grade";
import type { CutRow, RoutingRead, ScoreCut, ScorePath, ScoreRow, ScorecardData, ScorecardView } from "./scorecard";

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

function secs(v: number): string {
  const r = Math.round(v);
  return r >= 120 ? `${(v / 60).toFixed(1)} min` : `${r} s`;
}

/** The delay that was really replayed: the first stored reading at or after the delay asked for. */
function delayWords(r: ScoreRow): string {
  if (!r.fillDelaySec) return "none reached";
  return `${secs(r.fillDelaySec.median)} <span class="q">(longest ${secs(r.fillDelaySec.max)})</span>`;
}

function rowHtml(r: ScoreRow): string {
  const sent = r.lagSec === 0 ? "the same" : `${usd(r.sentAnywayMc)}${r.sentAnywayNotPriced ? ` <span class="q">(${count(r.sentAnywayNotPriced)} not priced)</span>` : ""}`;
  const unknown = `${count(r.unknown)}${r.unknownShare === null ? "" : ` <span class="q">(${(r.unknownShare * 100).toFixed(1)}% of the signals)</span>`}`;
  return `<tr><th>${esc(when(r.lagSec))}</th><td>${delayWords(r)}</td><td>${count(r.captured)}</td><td>${count(r.gone)}</td><td>${unknown}</td><td>${share(r.survivedShare)}</td><td>${usd(r.capturedMc)}</td><td>${sent}</td></tr>`;
}

function cutRowHtml(r: CutRow): string {
  return `<tr><th>${esc(r.label)}</th><td>${count(r.signals)}</td><td>${count(r.captured)}</td><td>${count(r.gone)}</td><td>${count(r.unknown)}</td><td>${share(r.survivedShare)}</td><td>${usd(r.capturedMc)}</td></tr>`;
}

function cutHtml(c: ScoreCut, size: number): string {
  const note = c.note ? `<p class="q">${esc(c.note)}</p>` : "";
  return `<h3>${esc(c.by)}</h3><table><thead><tr><th></th><th>Signals</th><th>Still there</th><th>Gone</th><th>Not known</th><th>Still there, of those known</th><th>Dollars at ${count(size)} contracts a trade</th></tr></thead><tbody>${c.rows.map(cutRowHtml).join("")}</tbody></table>${note}`;
}

/** The sums at the whole size on the book, kept out of the table: they are a ceiling, and are said as one. */
function atBookWords(p: ScorePath): string {
  if (!p.signals || !p.rows.length) return "";
  const each = p.rows.map((r) => `${usd(r.capturedAtBookMc)} ${r.lagSec === 0 ? "at once" : esc(when(r.lagSec))}${r.largestAtBookMc === null ? "" : ` (largest single trade ${usd(r.largestAtBookMc)})`}`).join("; ");
  return `<p class="q">A ceiling, not a count of money that was there to take: at the whole size on the book in place of ${count(p.sizeContracts)} contracts, the trades still there add up to ${each}. That size was seen at one instant on each signal, a first order moves the price for the rest of it, and one large trade can be most of the sum.</p>`;
}

function pathHtml(p: ScorePath): string {
  if (p.error) return `<section><h2>${esc(p.name)}</h2><p class="warn">This path could not be read: ${esc(p.error)}. No figure is shown for it.</p></section>`;
  const rate = p.signalsPerDay === null ? "Too little stored yet to give a rate a day." : `About <b>${count(p.signalsPerDay)}</b> a day.`;
  const head = `<p class="lead"><b>${count(p.signals)}</b> signals in ${esc(span(p))} (${count(p.stored)} readings, stored ${esc(every(p.everySec))}). ${rate}</p>`;
  const none = p.stored === 0 ? `<p class="warn">No stored books were found for these days.</p>` : "";
  const table = p.rows.length
    ? `<table><thead><tr><th>If the orders arrive</th><th>Delay really replayed</th><th>Still there</th><th>Gone</th><th>Not known</th><th>Still there, of those known</th><th>Dollars at ${count(p.sizeContracts)} contracts a trade</th><th>Sent anyway, at ${count(p.sizeContracts)} contracts</th></tr></thead><tbody>${p.rows.map(rowHtml).join("")}</tbody></table>`
    : "";
  const shown = p.signals ? `<p class="q">What the signal readings showed, before any delay: ${usd(p.shownMc)} at ${count(p.sizeContracts)} contracts a trade.</p>` : "";
  const cuts = p.cuts.length && p.cutLagSec !== null ? `<details open><summary>The same signals, cut by what was known when they fired (${esc(when(p.cutLagSec).toLowerCase())})</summary>${p.cuts.map((c) => cutHtml(c, p.sizeContracts)).join("")}</details>` : "";
  const notes = p.notes.length ? `<p class="q">${p.notes.map(esc).join(" ")}</p>` : "";
  const limits = p.assumptions.length ? `<details><summary>What this replay does not model</summary><ul>${p.assumptions.map((a) => `<li>${esc(a)}</li>`).join("")}</ul></details>` : "";
  return `<section><h2>${esc(p.name)}</h2><p>${esc(p.what)}</p><p class="q">${esc(p.rule)}</p>${head}${none}${table}${shown}${atBookWords(p)}${cuts}${notes}${limits}</section>`;
}

/* ---- the index, gold and oil fair prices against Kalshi's settlements ---- */

const pm = (v: number, se: number | null, digits: number): string => `${v.toFixed(digits)}${se === null ? "" : ` <span class="q">± ${se.toFixed(digits)}</span>`}`;
const cents = (v: number | null): string => (v === null ? "none" : `${v.toFixed(1)}¢`);
const signed = (v: number): string => `${v > 0 ? "+" : v < 0 ? "-" : ""}${Math.abs(v).toFixed(2)}¢`;
const stamp = (iso: string | null): string => (iso ? `${iso.slice(0, 16).replace("T", " ")} UTC` : "none");
const TENOR_WORDS: Record<string, string> = { fifteen: "On the quarter hour", hourly: "On the hour", daily: "On the day", weekly: "On the week", monthly: "On the month", yearly: "On the year" };

function gradeRow(label: string, c: GradeCut): string {
  const none = `<td>none</td>`;
  return `<tr><th>${esc(label)}</th><td>${count(c.ladders)}</td><td>${count(c.rows)}</td>${c.brierFair === null ? none : `<td>${c.brierFair.toFixed(4)}</td>`}${c.brierKalshi === null ? none : `<td>${c.brierKalshi.toFixed(4)}</td>`}${c.brierDiff === null ? none : `<td>${pm(c.brierDiff.mean, c.brierDiff.se, 4)}</td>`}${c.slope === null ? none : `<td>${pm(c.slope.beta, c.slope.se, 2)}</td>`}${c.kalshiInsideBand === null ? none : `<td>${(c.kalshiInsideBand * 100).toFixed(1)}%</td>`}</tr>`;
}

function flagRow(label: string, f: FlaggedCut): string {
  if (!f.trades) return `<tr><th>${esc(label)}</th><td>0</td><td>0</td><td>none</td><td>none</td><td>none</td></tr>`;
  return `<tr><th>${esc(label)}</th><td>${count(f.trades)}</td><td>${count(f.ladders)}</td><td>${f.won === null ? "none" : `${(f.won * 100).toFixed(1)}%`}</td><td>${f.meanCents === null ? "none" : `${signed(f.meanCents)}${f.seCents === null ? "" : ` <span class="q">± ${f.seCents.toFixed(2)}¢</span>`}`}</td><td>${f.meanOutsideBandCents === null ? "none" : `${f.meanOutsideBandCents.toFixed(2)}¢`}</td></tr>`;
}

function gradeHtml(g: IndexGrade | { error: string } | null): string {
  if (!g) return "";
  const title = `<h2>Index, gold and oil: the fair prices against what Kalshi settled</h2>`;
  if ("error" in g) return `<section>${title}<p class="warn">The grading could not be read: ${esc(g.error)}. No figure is shown for it.</p></section>`;
  const what = `<p>Not a replay of a trade. Every stored reading of the index page holds a fair price beside each Kalshi price. When a ladder settles, Kalshi's own result says which contracts paid, and each fair price is marked against it. Measured, from Kalshi's public results.</p>`;
  const lead = `<p class="lead"><b>${count(g.ladders.settled)}</b> ladders settled, of ${count(g.ladders.seen)} seen on ${count(g.readings)} stored readings (${esc(stamp(g.firstAt))} to ${esc(stamp(g.lastAt))}). ${count(g.ladders.waiting)} ${g.ladders.waiting === 1 ? "is past its close" : "are past their close"} with no result read yet and ${count(g.ladders.open)} ${g.ladders.open === 1 ? "has" : "have"} not closed.</p>`;
  const notes = g.notes.length ? `<p class="q">${g.notes.map(esc).join(" ")}</p>` : "";
  if (!g.all.rows) return `<section>${title}${what}${lead}<p class="q">Nothing to grade yet: no settled ladder has a stored reading with a fair price and a tight Kalshi book.</p>${notes}</section>`;

  const head = `<thead><tr><th></th><th>Ladders</th><th>Rows</th><th>Squared error, fair price</th><th>Squared error, Kalshi's middle</th><th>Difference</th><th>Share of the gap the settlement gave the fair price</th><th>Kalshi's middle inside the band</th></tr></thead>`;
  const group = (name: string, rows: string[]): string => (rows.length ? `<tr><th colspan="8" class="grp">${esc(name)}</th></tr>${rows.join("")}` : "");
  const table = `<table>${head}<tbody>${gradeRow("All", g.all)}${group(
    "By market",
    g.byMarket.map((c) => gradeRow(c.name, c)),
  )}${group(
    "By the kind of ladder",
    g.byTenor.map((c) => gradeRow(TENOR_WORDS[c.tenor] ?? c.tenor, c)),
  )}${group(
    "By the time left to the close when the reading was stored",
    g.byTimeLeft.map((c) => gradeRow(c.timeLeft, c)),
  )}${group(
    "By the UTC day the ladder settled",
    g.byDay.map((c) => gradeRow(c.day, c)),
  )}</tbody></table>`;
  const read = `<p class="q">How to read it. Squared error is the mean of (price minus result) squared, with the result 1 for a contract that paid and 0 for one that did not: lower is better, and a price of 50¢ on everything scores 0.25. Difference is the fair price's error minus Kalshi's: under 0 the fair price was the closer of the two. The share of the gap is 1 when the settlements sided fully with the fair price where the two disagreed, and 0 when Kalshi's own price was right and the gap was noise. The figure after ± is one error, worked out over ladders, because the rows of a ladder share one settlement. Ladders that settle the same day still lean on the same move, so the true error is wider than the one shown. Rows on a reading that did not grade its ladder (${count(g.rowsNotGraded)}) are left out. So are rows where Kalshi's own book was wider than ${KALSHI_TIGHT_CENTS}¢ or had one side only (${count(g.rowsWideBook)}): the middle of a book that wide is not a price, and set against it any fair price looks good. Those rows are still in the table of how often contracts paid.</p>`;
  const verdict = `<p><b>${esc(verdictOf(g.all))}</b></p>`;

  const calRows = g.calibration
    .filter((c) => c.rows > 0)
    .map((c) => `<tr><th>${c.from}¢ to ${c.to}¢</th><td>${count(c.rows)}</td><td>${count(c.ladders)}</td><td>${cents(c.meanFairCents)}</td><td>${cents(c.paidCents)}</td><td>${cents(c.meanKalshiCents)}</td></tr>`)
    .join("");
  const calibration = calRows
    ? `<h3>Did contracts priced near 30¢ pay about 30 times in 100?</h3><table><thead><tr><th>Fair price</th><th>Rows</th><th>Ladders</th><th>Mean fair price</th><th>Paid, per 100</th><th>Kalshi's mean middle</th></tr></thead><tbody>${calRows}</tbody></table><p class="q">A bucket on few ladders is one or two settlements seen many times; read the ladders column before the last two.</p>`
    : "";

  const f = g.flagged;
  const every = f.storedEverySec === null ? "" : ` Readings are stored about every ${secs(f.storedEverySec)}, so a contract listed and gone between two of them is not here.`;
  const few = f.all.trades && f.all.ladders < FEW_LADDERS ? ` Under ${FEW_LADDERS} ladders this is a count, not a result.` : "";
  const list = `<h3>The contracts the page listed outside the band</h3><p class="q">Each one taken once at the listed price when it was first listed, held to the settlement, after Kalshi's taker fee. Paper only, at one contract: it assumes the listed price was still there for the order, which a slow order will not find.${every}${few}</p><table><thead><tr><th></th><th>Trades</th><th>Ladders</th><th>Made money</th><th>Cents a contract, after the fee</th><th>How far outside the band it was listed</th></tr></thead><tbody>${flagRow("All", f.all)}${flagRow("Listed to buy", f.buy)}${flagRow("Listed to sell", f.sell)}${f.byMarket.map((m) => flagRow(m.name, m)).join("")}</tbody></table>`;
  return `<section>${title}${what}${lead}${table}${verdict}${read}${calibration}${list}${notes}</section>`;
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
<p class="sub">How to read a row: a signal is the first stored reading that shows the trade. "Still there" is what a trader arriving that much later would still have found, after fees. "Not known" is never counted as there or gone, so read "still there, of those known" beside how many were not known. "Delay really replayed" is the delay to the first stored reading at or after the one asked for: the books are stored at intervals, so the delay asked for is the least. "Sent anyway" is the same orders sent at market whether or not the price was still there.</p>
${card.paths.map(pathHtml).join("")}${gradeHtml(card.indexes)}${routingHtml(card.routing)}${not}`;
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
h1{font-size:22px;margin:0 0 6px}h2{font-size:17px;margin:26px 0 6px}h3{font-size:14px;margin:14px 0 2px}
th.grp{text-align:left;color:#4b5563;font-weight:600;padding-top:12px}
.sub,.q{color:#4b5563;font-size:13px}.lead{font-size:15px}.warn{color:#b45309}
table{border-collapse:collapse;width:100%;margin:8px 0;font-size:13px}
th,td{border-bottom:1px solid #e5e7eb;padding:6px 8px;text-align:right;vertical-align:top}
thead th{color:#4b5563;font-weight:600}th:first-child{text-align:left}
details{margin:6px 0;font-size:13px;color:#4b5563}li{margin:3px 0}
</style></head><body>${pageLinksHtml(opts.links, "Scorecard")}<h1>Edge scorecard</h1>${body}</body></html>`;
}
