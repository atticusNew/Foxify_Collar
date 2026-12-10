/**
 * The short page for a reader under a firm's name: the S&P 500 and the Nasdaq 100, the
 * contracts that settle on the hour or in 15 minutes, and five things a row says. It is the
 * same reading as the long page (html.ts) with everything else left off: no gold, no oil, no
 * contract settling later than the hour, no clean score, no room to quote, no Launch, no
 * count of runs. Nothing is worked out here that the reading did not already hold.
 *
 * The five steps at the top are the order the page is read in, and the order the columns are
 * in: the question, where the index is now, what yes is worth there, whether Kalshi's price is
 * outside the band after the fee, and the futures that offset it.
 *
 * Results only, as on every page under a firm's name (feed.ts says why): no input to a fair
 * price, no supplier, no setting name. "Cheap" and "dear" are against the fair band after
 * Kalshi's fee and say so; the page recommends nothing and places nothing.
 *
 * It uses the stylesheet variables and class names of the long page, so a brand's shell
 * (brand.ts) themes it the same way. No em dashes in copy.
 */

import { MIN_QTY, nextTrading } from "./model";
import { nearRows, rowLevel, type AssetView, type LadderView, type MacroReport, type RowView } from "./report";
import { partnerReason } from "./feed";
import { et, offsetWords, sizeWords, span, ungraded } from "./html";
import type { AssetId, Standout, Tenor } from "./types";

/** the markets the short page carries, in this order */
export const FOCUS_ASSETS: readonly AssetId[] = ["sp500", "nasdaq100"];
/** the kinds of contract it carries and how many of each, the soonest first; hourly before the 15 minute one */
export const FOCUS_SHOWN: ReadonlyArray<{ tenor: Tenor; count: number }> = [
  { tenor: "hourly", count: 2 },
  { tenor: "fifteen", count: 1 },
];
/** rows shown either side of the money */
const ROWS_EACH_SIDE = 4;

const esc = (s: unknown): string => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] as string);
const num = (v: number, digits = 0): string => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const cents = (v: number, digits = 1): string => `${v.toFixed(digits)}¢`;
const px = (v: number): string => (Number.isInteger(v) ? v.toFixed(0) : v.toFixed(1));
const plural = (n: number, one: string, many = `${one}s`): string => `${num(n)} ${n === 1 ? one : many}`;

const TENOR_WORD: Partial<Record<Tenor, string>> = { fifteen: "15 minutes", hourly: "Hourly" };

/** The ladders of a market that the short page shows. A market's ladders come in the order they settle in. */
export function focusLadders(a: Pick<AssetView, "ladders">): LadderView[] {
  return FOCUS_SHOWN.flatMap(({ tenor, count }) => a.ladders.filter((l) => l.tenor === tenor).slice(0, count));
}

/** The reading cut down to what the short page shows, so a count made over it is a count of what is on the page. */
export function focusReport(d: MacroReport): MacroReport {
  const assets = FOCUS_ASSETS.flatMap((id) => d.assets.filter((a) => a.id === id)).map((a) => ({ ...a, ladders: focusLadders(a) }));
  const events = new Set(assets.flatMap((a) => a.ladders.map((l) => l.event)));
  return { ...d, assets, standouts: d.standouts.filter((s) => events.has(s.event)) };
}

/** A side of a row stands outside its band by at least what the page marks. */
const marked = (s: Standout | null, min: number): s is Standout => s !== null && s.pastBandCents >= min;

function kalshiCell(r: RowView): string {
  const side = (priceCents: number, qty: number, has: boolean): { price: string; size: string } => {
    if (!has) return { price: `<span class="dim">none</span>`, size: "0" };
    const thin = qty < MIN_QTY;
    return { price: thin ? `<span class="dim">${px(priceCents)}</span>` : `<b>${px(priceCents)}</b>`, size: thin ? "no size" : sizeWords(qty) };
  };
  const bid = side(r.bidCents, r.bidQty, r.bidCents > 0);
  const ask = side(r.askCents, r.askQty, r.askCents < 100);
  return `<td>${bid.price} / ${ask.price}<small>${bid.size} × ${ask.size}</small></td>`;
}

/** Step four in one cell: Kalshi's price against the band, after the fee. */
function againstCell(l: LadderView, r: RowView, min: number): string {
  if (l.notGraded !== null) return `<td class="dim">not marked</td>`;
  if (marked(r.buy, min)) return `<td class="hot"><b>Cheap</b><small>the offer is ${cents(r.buy.pastBandCents)} under the band after the fee · ${sizeWords(r.buy.qty)} at that price</small></td>`;
  if (marked(r.sell, min)) return `<td class="hot"><b>Dear</b><small>the bid is ${cents(r.sell.pastBandCents)} over the band after the fee · ${sizeWords(r.sell.qty)} at that price</small></td>`;
  if (r.buy || r.sell) return `<td class="dim">at the edge of the band</td>`;
  return `<td class="dim">inside the band</td>`;
}

/** The level in the words the other rows use: Kalshi words a 15 minute contract's level as a target price. */
function levelWords(a: AssetView, r: RowView): string {
  return /^[\d$]/.test(r.label) || r.kind !== "above" || r.lower === undefined ? r.label : `${num(r.lower, a.decimals)} or above`;
}

function rowHtml(a: AssetView, l: LadderView, r: RowView, atm: boolean, min: number): string {
  const lbl = `<td class="lbl"><b>${esc(levelWords(a, r))}</b>${atm ? "<small>nearest the index</small>" : ""}</td>`;
  const f = r.fair;
  if (!f) return `<tr${atm ? ' class="atm"' : ""}>${lbl}${kalshiCell(r)}<td colspan="3" class="dim">no fair price this far from the index</td></tr>`;
  const per1000 = (-1000 * f.deltaPerUnit) / a.offset.dollarsPerUnit;
  return `<tr${atm ? ' class="atm"' : ""}>${lbl}${kalshiCell(r)}<td><b>${cents(f.p * 100)}</b><small>band ${cents(f.lo * 100)} to ${cents(f.hi * 100)}</small></td>${againstCell(l, r, min)}<td>${esc(offsetWords(per1000, a.offset.short))}</td></tr>`;
}

/** Why a ladder is shown and not marked, in the few words its line has room for; the sentence under it (feed.ts) says the rest. */
const WHY_NOT: Partial<Record<NonNullable<LadderView["notGradedFor"]>, string>> = {
  settling: "within five minutes of settling",
  price: "the price it is set against is too old",
  options: "its fair prices are too old to mark against",
  standIn: "the price read and Kalshi's prices disagree",
  level: "our delayed price is behind Kalshi's own prices",
};

/** What a ladder's line says, open or shut. */
function ladderSummary(l: LadderView, min: number, sharedReason: boolean): string {
  if (l.swingFrom === null) return `<span class="dim">no fair price on this reading</span>`;
  if (l.notGraded !== null) return `<span class="dim">${sharedReason ? "shown, not marked" : `not marked${l.notGradedFor && WHY_NOT[l.notGradedFor] ? `: ${WHY_NOT[l.notGradedFor]}` : " on this reading"}`}</span>`;
  const cheap = l.rows.filter((r) => marked(r.buy, min)).length;
  const dear = l.rows.filter((r) => marked(r.sell, min)).length;
  if (!cheap && !dear) return `<span class="dim">every Kalshi price is inside its band</span>`;
  return `<b class="hot">${[cheap ? `${num(cheap)} cheap` : "", dear ? `${num(dear)} dear` : ""].filter(Boolean).join(" · ")}</b>`;
}

function ladderHtml(d: MacroReport, a: AssetView, l: LadderView, open: boolean, sharedReason: boolean): string {
  const withFair = l.swingFrom !== null;
  const rows = nearRows(l, ROWS_EACH_SIDE);
  let atm: RowView | null = null;
  if (l.forward !== null) for (const r of rows) if (!atm || Math.abs(rowLevel(r) - l.forward) < Math.abs(rowLevel(atm) - l.forward)) atm = r;
  const when = et(l.settlesAt, d.at);
  const expected = l.forward !== null ? ` The index expected then: <b>${num(l.forward, a.decimals)}</b>.` : "";
  const reason = (l.noFair || (withFair && l.notGraded && !sharedReason) || !withFair ? partnerReason(l, withFair) : null) ?? "";
  const head = withFair
    ? `<th>Yes if the index is<br><small>at ${esc(et(l.settlesAt, d.at, false))}</small></th><th>Kalshi<br><small>yes bid / offer · size</small></th><th>Fair price<br><small>and its band</small></th><th>Kalshi against the band<br><small>after Kalshi's fee</small></th><th>Offset<br><small>futures per 1,000 bought</small></th>`
    : `<th>Yes if the index is<br><small>at ${esc(et(l.settlesAt, d.at, false))}</small></th><th>Kalshi<br><small>yes bid / offer · size</small></th>`;
  const body = withFair ? rows.map((r) => rowHtml(a, l, r, r === atm, d.minPastBandCents)).join("") : rows.map((r) => `<tr${r === atm ? ' class="atm"' : ""}><td class="lbl"><b>${esc(levelWords(a, r))}</b></td>${kalshiCell(r)}</tr>`).join("");
  return `<details class="ladder" data-keep="l:${esc(l.event)}"${open ? " open" : ""}><summary><h3>${esc(TENOR_WORD[l.tenor] ?? l.tenor)} · settles ${when}</h3><span class="meta">in ${span(l.secondsLeft)}</span><span class="sum">${ladderSummary(l, d.minPastBandCents, sharedReason)}</span></summary>
<p class="q">Each row asks: will the ${esc(a.name)} be at the level shown at ${esc(et(l.settlesAt, d.at, false))}? Yes pays $1.${expected}</p>${reason ? `<p class="warn">${esc(reason)}</p>` : ""}
<div class="tbl${withFair ? "" : " narrow"}"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div></details>`;
}

function marketHtml(d: MacroReport, a: AssetView, sharedReason: boolean): string {
  const ref = a.reference;
  const now = ref
    ? `<b class="now">${num(ref.read.price, a.decimals)}</b><span class="dim">${esc(ref.what)} · printed ${et(ref.read.atMs, d.at)}, ${span(a.referenceAgeSec ?? 0)} ago</span>`
    : `<b class="now bad">price not read</b><span class="dim">no trade price on this reading</span>`;
  const hedge = `<span class="hedge">Offset with <b>${esc(a.offset.short)}</b> <span class="dim">${esc(a.offset.name)} · ${esc(a.offset.per)}</span></span>`;
  const min = d.minPastBandCents;
  const outside = (l: LadderView): boolean => l.notGraded === null && l.rows.some((r) => marked(r.buy, min) || marked(r.sell, min));
  // the soonest hourly ladder is open, and so is any other with a price outside its band
  const none = a.ladders.length ? "" : `<p class="dim">Kalshi lists no hourly or 15 minute contract on the ${esc(a.name)} right now.</p>`;
  const failed = a.failed.length ? `<p class="bad">Not answering on this reading: ${a.failed.map((f) => esc(f.series)).join(", ")}.</p>` : "";
  return `<section class="mkt" data-market="${esc(a.id)}"><div class="mh"><h2>${esc(a.name)}</h2>${now}${hedge}</div>${failed}${none}
${a.ladders.map((l, i) => ladderHtml(d, a, l, i === 0 || outside(l), sharedReason)).join("\n")}</section>`;
}

/** The one notice a reading with nothing marked carries, in place of the same line under every ladder. */
function shutBanner(f: MacroReport): string {
  const why = ungraded(f);
  if (!why) return "";
  if (why === "mixed") return `<div class="banner" data-part="shut"><b>Nothing is marked on this reading.</b> Each ladder says why. Marking starts again on the first reading that clears it.</div>`;
  const nowMs = Date.parse(f.at);
  const trading = nextTrading(nowMs);
  const resume = trading > nowMs ? `Futures trade again <b>${et(trading, f.at)}</b>, and marking starts on the first reading with a fresh price after that.` : "Marking starts again on the first reading with a fresh price.";
  return `<div class="banner" data-part="shut"><b>${trading > nowMs ? "The markets are shut, so nothing is marked right now." : "The prices read are too old, so nothing is marked right now."}</b> Fair prices below are as of the last price read. ${resume}</div>`;
}

/** The part of the short page that changes every reading. */
export function renderFocusBody(d: MacroReport): string {
  const f = focusReport(d);
  const shut = ungraded(f);
  const min = d.minPastBandCents;
  const rows = f.assets.flatMap((a) => a.ladders.filter((l) => l.notGraded === null).flatMap((l) => l.rows));
  const cheap = rows.filter((r) => marked(r.buy, min)).length;
  const dear = rows.filter((r) => marked(r.sell, min)).length;
  const priced = f.assets.some((a) => a.ladders.some((l) => l.swingFrom !== null));
  const outside = !priced
    ? `<span>Outside the band <b>not marked</b><small>no fair price on this reading</small></span>`
    : shut
      ? `<span>Outside the band <b>not marked</b><small>nothing is marked on this reading</small></span>`
      : cheap + dear
        ? `<span>Outside the band <b class="hot">${num(cheap + dear)}</b><small>${[cheap ? `${num(cheap)} cheap` : "", dear ? `${num(dear)} dear` : ""].filter(Boolean).join(" · ")}, after Kalshi's fee</small></span>`
        : `<span>Outside the band <b>0</b><small>every Kalshi price shown is inside its band</small></span>`;
  const ladders = f.assets.reduce((n, a) => n + a.ladders.length, 0);
  const failedPrices = d.pricesFailed.length ? `<p class="bad">Prices not read on this reading: ${d.pricesFailed.map((x) => esc(x.symbol)).join(", ")}.</p>` : "";
  return `<div class="strip"><span>As of <b>${et(d.at, d.at)}</b><small>${plural(ladders, "ladder")} shown · one reading every ${d.intervalSec} seconds</small></span>${outside}</div>
${failedPrices}
${shutBanner(f)}
${f.assets.map((a) => marketHtml(d, a, shut === "price")).join("\n")}`;
}

export interface FocusPageOptions {
  refreshSec: number;
  /** where the page is mounted, for the call its own script makes */
  base?: string;
  /** the key that call carries, when the mount needs one */
  token?: string;
  /** where the same results are served to a platform, with the key in a header */
  feedBase?: string;
  /** where the firm's own fills are taken in */
  fillsPath?: string;
  /** the manual for the feed, as a page */
  manualHref?: string;
}

/** The five things a row says, in the order the columns are in. */
export const FOCUS_STEPS: ReadonlyArray<{ title: string; text: string }> = [
  { title: "The question", text: "Each row is a yes or no: will the index be at that level at the time shown? Yes pays $1." },
  { title: "Where the index is now", text: "The price beside each market. Your futures feed sees it tick by tick." },
  { title: "What yes is worth", text: "The fair price: the chance of yes at that price, in cents, with a band for what cannot be known exactly." },
  { title: "Cheap or dear", text: "A Kalshi price outside the whole band after Kalshi's fee is marked. Inside the band there is nothing to do." },
  { title: "The offset", text: "The futures that cancel the first move of 1,000 contracts, so what is held is the gap and not the market." },
];

/** How the same results reach a firm's own engine: four lines, and the manual for the rest. */
function engineHtml(opts: FocusPageOptions): string {
  if (!opts.feedBase) return "";
  const fills = opts.fillsPath ? `<li><b>Send your fills back.</b> <code>POST ${esc(opts.fillsPath)}</code>, under a key of its own. The record is then graded on fills, not on paper.</li>` : "";
  const manual = opts.manualHref ? ` <a href="${esc(opts.manualHref)}">The manual</a> has every field.` : "";
  return `<section class="engine"><h2>With your engine</h2>
<ol>
<li><b>Pull the table for a ladder.</b> <code>GET ${esc(opts.feedBase)}/indexes/ladder?event=&lt;Kalshi event&gt;</code>, the key in a header. It gives each contract's fair price and band at a row of futures prices, and says how long it is good for.</li>
<li><b>Read your own live futures price into it.</b> That is the fair price and the band now, worked out on your machine. Your engine never waits on this service.</li>
<li><b>Compare with Kalshi's live bid and offer.</b> Outside the band after the fee, your engine decides. Your keys, your speed.</li>
${fills}
</ol>
<p class="dim">The futures prices on this page are delayed about ten minutes and it reads once a minute, so it shows the method and not a price to trade on.${manual}</p></section>`;
}

export function renderFocusHtml(d: MacroReport, opts: FocusPageOptions): string {
  const base = (opts.base ?? "").replace(/\/$/, "");
  const q = opts.token ? `?k=${encodeURIComponent(opts.token)}&` : "?";
  const steps = FOCUS_STEPS.map((s, i) => `<li><b><i>${i + 1}</i>${esc(s.title)}</b><span>${esc(s.text)}</span></li>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>S&amp;P 500 and Nasdaq 100 on Kalshi</title>
<style>
:root{--ink:#111;--dim:#6b7280;--line:#e5e7eb;--k:#0a66c2;--hot:#b91c1c;--warm:#b45309;--ok:#047857}
*{box-sizing:border-box}body{margin:0;font:14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;color:var(--ink);background:#fff}
main{max-width:1240px;margin:0 auto;padding:14px 16px 40px}h1{font-size:18px;margin:0;letter-spacing:-.01em}h1 small{display:inline;color:var(--dim);font-weight:400;font-size:13px;margin-left:8px}
h2{font-size:16px;margin:0}h3{font-size:14px;margin:0}p{margin:6px 0}small{color:var(--dim);font-size:11px;display:block}.dim{color:var(--dim)}.hot{color:var(--hot);font-weight:600}.bad{color:var(--hot)}.warn{color:var(--warm);font-size:12px;margin:4px 0}
.steps{list-style:none;display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin:12px 0 0;padding:0}.steps li{border:1px solid var(--bx-line2,var(--line));border-radius:8px;padding:9px 11px;background:var(--bx-panel,#fafafa);font-size:12px}
.steps b{display:flex;align-items:center;gap:7px;font-size:13px;margin-bottom:3px}.steps i{font-style:normal;display:inline-flex;align-items:center;justify-content:center;width:19px;height:19px;border-radius:50%;background:var(--k);color:var(--bx-bg,#fff);font-size:11px;font-weight:700;flex:none}.steps span{color:var(--dim)}
.strip{display:flex;flex-wrap:wrap;gap:8px 28px;align-items:flex-start;margin:12px 0 2px;padding:8px 12px;border:1px solid var(--line);border-radius:8px;background:#fafafa}.strip b{font-variant-numeric:tabular-nums;font-size:15px}
.banner{border:1px solid var(--warm);border-left-width:4px;border-radius:8px;padding:10px 14px;margin:12px 0 4px;font-size:13px;line-height:1.5}
.mkt{margin-top:22px}.mh{display:flex;align-items:baseline;gap:6px 12px;flex-wrap:wrap;padding-bottom:6px;border-bottom:1px solid var(--bx-line2,var(--line))}.mh .now{font-size:16px;font-variant-numeric:tabular-nums}.mh .dim{font-size:12px}.mh .hedge{margin-left:auto;font-size:12px}
details.ladder{border-bottom:1px solid var(--line)}details.ladder[open]{padding-bottom:12px}
details.ladder>summary{display:flex;align-items:baseline;gap:6px 12px;flex-wrap:wrap;padding:9px 0 7px;cursor:pointer;list-style:none}details.ladder>summary::-webkit-details-marker{display:none}
details.ladder>summary::before{content:"\\25B8";color:var(--dim);width:10px;flex:none}details.ladder[open]>summary::before{content:"\\25BE"}details.ladder>summary:hover::before{color:var(--k)}
.meta{font-size:12px;color:var(--dim)}.sum{font-size:12px;margin-left:auto;text-align:right}.q{font-size:12px;color:var(--dim);margin:0 0 6px}.q b{color:var(--ink)}
.tbl{overflow-x:auto}.tbl.narrow{max-width:520px}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th{font-weight:600;text-align:left;color:var(--dim);font-size:11px;border-bottom:1px solid var(--line);padding:4px 8px;vertical-align:bottom;white-space:nowrap}
td{padding:6px 8px;border-bottom:1px solid var(--line);white-space:nowrap;vertical-align:top}td.lbl b{font-size:14px}td small{white-space:normal;max-width:260px}tr.atm td{background:#fafafa}
.engine{margin-top:30px;padding-top:14px;border-top:1px solid var(--bx-line2,var(--line));font-size:13px}.engine ol{margin:8px 0;padding-left:20px}.engine li{margin:5px 0;color:var(--dim)}.engine li b{color:var(--ink)}.engine code{background:var(--bx-field,#f3f4f6);padding:1px 5px;border-radius:4px;color:var(--ink);font-size:12px}.engine a{color:var(--k)}
.fine{margin-top:16px;color:var(--dim);font-size:12px}
@media (max-width:900px){.steps{grid-template-columns:1fr 1fr}}@media (max-width:560px){.steps{grid-template-columns:1fr}.meta,.sum{margin-left:22px;text-align:left;width:100%}.mh .hedge{margin-left:0}}
</style></head><body><main>
<header><h1>S&amp;P 500 and Nasdaq 100 on Kalshi <small>the contracts that settle on the hour or in 15 minutes, each against its fair price · read-only</small></h1></header>
<ol class="steps">${steps}</ol>
<div id="body">${renderFocusBody(d)}</div>
${engineHtml(opts)}
<p class="fine">Kalshi's prices and sizes are from its public listing, up to 15 seconds old. The fee is Kalshi's taker fee; costs on the futures side are not counted. A ladder is shown and not marked when it is within five minutes of settling, when the price it is set against is too old, or when our delayed price has fallen behind Kalshi's own prices; its line says which. The fair prices have not yet been graded against enough settlements to say how good they are. Nothing here places an order or recommends one.</p>
</main>
<script>
(function(){
  var BASE=${JSON.stringify(base)},Q=${JSON.stringify(q)},every=${Math.max(20, opts.refreshSec)}*1000,body=document.getElementById('body'),kept={};
  function tick(){fetch(BASE+'/fragment'+Q+'t='+Date.now(),{cache:'no-store'}).then(function(r){if(r.status===410){location.reload();return null}return r.ok?r.text():null}).then(function(h){
    if(!h)return;var was={};
    // nothing folds under the reader: what was open stays open, and only he shuts it
    body.querySelectorAll('details[data-keep]').forEach(function(x){if(x.open)was[x.getAttribute('data-keep')]=1});
    body.innerHTML=h;
    body.querySelectorAll('details[data-keep]').forEach(function(x){var k=x.getAttribute('data-keep');if(kept.hasOwnProperty(k))x.open=kept[k];else if(was[k])x.open=true});
  }).catch(function(){})}
  setInterval(tick,every);
  document.addEventListener('click',function(e){
    var sm=e.target.closest?e.target.closest('summary'):null,dt=sm?sm.parentNode:null;
    if(dt&&dt.getAttribute&&dt.getAttribute('data-keep'))setTimeout(function(){kept[dt.getAttribute('data-keep')]=dt.open},0);
  });
})();
</script></body></html>`;
}
