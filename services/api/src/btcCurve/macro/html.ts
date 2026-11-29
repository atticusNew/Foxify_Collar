/**
 * The reading as a page. Server-rendered, no script; it refreshes itself.
 *
 * What it says and does not say. It shows Kalshi prices, a fair price built from option
 * quotes, and where a Kalshi price sits outside the fair band after Kalshi's fee. It does not
 * call anything an opportunity, and with no option quotes connected it shows no fair price
 * and grades nothing. No em dashes in copy.
 *
 * The page uses the stylesheet variables and class names of the BTC curve page, so the shell
 * of a brand (brand.ts) themes it the same way.
 */

import { pageLinksHtml, type PageLink } from "../pageLinks";
import { nearRows, rowLevel, type AssetView, type LadderView, type MacroReport, type RowView } from "./report";
import type { Standout, Tenor } from "./types";

const esc = (s: unknown): string => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] as string);
const num = (v: number, digits = 0): string => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const cents = (v: number, digits = 1): string => `${v.toFixed(digits)}¢`;
const signed = (v: number, digits = 1): string => {
  const zero = Math.abs(v) < 0.5 * 10 ** -digits;
  return `${zero ? "" : v > 0 ? "+" : "−"}${Math.abs(v).toFixed(digits)}¢`;
};
const usd = (v: number): string => `$${num(v, 2)}`;
const et = (iso: string | number, withDay = true): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso);
  return `${d.toLocaleString("en-US", { timeZone: "America/New_York", ...(withDay ? { weekday: "short", month: "short", day: "numeric" } : {}), hour: "numeric", minute: "2-digit" })} ET`;
};

/** A length of time in the largest unit that reads well. */
export function span(sec: number): string {
  if (sec < 90) return `${Math.max(0, Math.round(sec))} seconds`;
  if (sec < 5400) return `${Math.round(sec / 60)} minutes`;
  if (sec < 48 * 3600) return `${(sec / 3600).toFixed(1)} hours`;
  return `${(sec / 86400).toFixed(1)} days`;
}

const TENOR_WORD: Record<Tenor, string> = { hourly: "Hourly", daily: "Daily", weekly: "Weekly", monthly: "Monthly", yearly: "Year-end" };
/** ladders shown per tenor on the page; the rest are in the data */
const SHOWN_PER_TENOR = 2;
/** rows shown either side of the money */
const ROWS_EACH_SIDE = 6;

/** What to do on the futures side for 1,000 Kalshi contracts: negative sells. */
export function offsetWords(per1000: number, short: string): string {
  const n = Math.abs(per1000);
  if (n < 0.05) return `under 0.1 ${short}`;
  return `${per1000 < 0 ? "Sell" : "Buy"} ${n >= 10 ? num(n, 0) : n.toFixed(1)} ${short}`;
}

function standoutRow(d: MacroReport, s: Standout): string {
  const a = d.assets.find((x) => x.id === s.asset);
  const short = a?.offset.short ?? "";
  const act = s.side === "buy" ? `Yes offered at <b>${cents(s.priceCents)}</b>` : `Yes bid at <b>${cents(s.priceCents)}</b>`;
  return `<tr><td class="lbl">${esc(a?.name ?? s.asset)}</td><td>${esc(s.label)}<small>${esc(s.ticker)}</small></td><td>${et(s.settlesAt)}</td><td>${act}<small>${s.side === "buy" ? "under the band" : "over the band"}</small></td><td>${num(s.qty)}</td><td>${cents(s.fairCents)}<small>band ${cents(s.bandLoCents)} to ${cents(s.bandHiCents)}</small></td><td>${cents(s.feeCents, 2)}</td><td class="hot">${cents(s.pastBandCents)}</td><td>${usd(s.dollarsAtSize)}</td><td>${esc(offsetWords(s.offsetPer1000, short))}</td><td>${s.confirmed ? "live order book" : "listing, up to 15 s old"}</td></tr>`;
}

function outsideSection(d: MacroReport): string {
  const head = `<h2>1 · Outside the fair band after fees</h2>`;
  if (!d.optionSource) {
    return `${head}<div class="note"><b>No fair prices yet, so nothing is graded.</b> A fair price here is built from option quotes at each level, and no source of option quotes is connected. What shows below is real and live: every Kalshi ladder with its prices and sizes, the price each is set against, and how old that price is.</div>`;
  }
  const graded = d.assets.some((a) => a.ladders.some((l) => l.swingFrom !== null));
  const what = `<p>A Kalshi price is listed when it sits at least ${cents(d.minPastBandCents)} outside the whole fair band after Kalshi's taker fee: an offer under the band, or a bid over it. Largest dollars at the size on the book first. The largest have their live order book read before they are listed.</p>`;
  if (!graded) return `${head}${what}<div class="note">No fair price could be built on this reading, so nothing is graded. Each market below says why.</div>`;
  const gradedNow = d.assets.some((a) => a.ladders.some((l) => l.swingFrom !== null && l.notGraded === null));
  if (!gradedNow) {
    const oldest = Math.max(0, ...d.assets.map((a) => a.referenceAgeSec ?? 0));
    return `${head}${what}<div class="note"><b>Nothing is graded on this reading.</b> The prices the ladders are set against last printed up to ${span(oldest)} ago, and a price older than ${Math.round(d.maxPriceAgeSec / 60)} minutes is not graded against: with a market shut, a gap to its last print says nothing. The fair prices below are as of that print, and grading starts again on the first reading after the market prints.</div>`;
  }
  if (!d.standouts.length) {
    return `${head}${what}<div class="note"><b>Nothing stands outside its band after fees on this reading.</b></div>`;
  }
  const shown = d.standouts.slice(0, 25);
  const more = d.standouts.length > shown.length ? `<p class="dim">${num(d.standouts.length - shown.length)} more are in the data.</p>` : "";
  return `${head}${what}<div class="tbl"><table><thead><tr><th>Market</th><th>Contract</th><th>Settles</th><th>Kalshi</th><th>Size at that price</th><th>Fair price</th><th>Fee</th><th>Outside the band by</th><th>At that size</th><th>Offset per 1,000 contracts</th><th>Kalshi read</th></tr></thead><tbody>${shown.map((s) => standoutRow(d, s)).join("")}</tbody></table></div>${more}
<p class="dim">Outside the band by: cents per contract past the near edge of the band, after the fee. At that size: that figure times the contracts on the book at the price. Offset: the futures position that cancels the first move of the market, and only the first.</p>`;
}

function episodesSection(d: MacroReport): string {
  if (!d.optionSource) return "";
  const e = d.episodes;
  const since = d.collectingSince ? ` Counted since ${et(d.collectingSince)}.` : "";
  const lead =
    e.count === 0
      ? `<p>No run of two readings or more has ended in the last 24 hours.${e.open ? ` ${num(e.open)} going on now.` : ""}${since}</p>`
      : `<p><b>${num(e.count)}</b> run${e.count === 1 ? "" : "s"} of two readings or more ended in the last 24 hours. Half lasted ${span(e.medianSeconds ?? 0)} or less; the longest lasted ${span(e.longestSeconds ?? 0)}.${e.open ? ` ${num(e.open)} going on now.` : ""}${since}</p>`;
  const rows = e.latest
    .map((x) => {
      const a = d.assets.find((y) => y.id === x.asset);
      return `<tr><td class="lbl">${esc(a?.name ?? x.asset)}</td><td>${esc(x.label)}<small>${esc(x.ticker)}</small></td><td>${x.side === "buy" ? "Offer under the band" : "Bid over the band"}</td><td>${et(x.startedAt)}</td><td>${span(x.seconds)}<small>${num(x.cycles)} readings</small></td><td>${cents(x.peakPastBandCents)}</td><td>${num(x.minQty)}</td></tr>`;
    })
    .join("");
  const table = rows ? `<div class="tbl"><table><thead><tr><th>Market</th><th>Contract</th><th>What stood out</th><th>From</th><th>Lasted</th><th>Most it was outside by</th><th>Least size on the book</th></tr></thead><tbody>${rows}</tbody></table></div>` : "";
  return `<h2>2 · How long they last</h2><p class="dim">A run is one contract outside its band on the same side, reading after reading (one reading every ${d.intervalSec} seconds). It says how long a price stood, which is what decides whether an order can reach it.</p>${lead}${table}`;
}

function ladderRow(a: AssetView, l: LadderView, r: RowView, atm: boolean, withFair: boolean): string {
  const bid = r.bidCents > 0 ? cents(r.bidCents) : "none";
  const ask = r.askCents < 100 ? cents(r.askCents) : "none";
  const base = `<td class="lbl">${esc(r.label)}</td><td>${bid}</td><td>${r.bidCents > 0 ? num(r.bidQty) : ""}</td><td>${ask}</td><td>${r.askCents < 100 ? num(r.askQty) : ""}</td>`;
  const tail = `<td>${num(r.volume24h)}</td><td>${num(r.openInterest)}</td>`;
  if (!withFair) return `<tr${atm ? ' class="atm"' : ""}>${base}${tail}</tr>`;
  const f = r.fair;
  if (!f) return `<tr${atm ? ' class="atm"' : ""}>${base}<td colspan="5" class="dim">no fair price</td>${tail}</tr>`;
  const fee = (p: number): number => {
    const x = p / 100;
    return Math.ceil(l.feeTheta * x * (1 - x) * 100 * 1000) / 1000;
  };
  const buy = r.askCents < 100 ? f.p * 100 - r.askCents - fee(r.askCents) : null;
  const sell = r.bidCents > 0 ? r.bidCents - fee(r.bidCents) - f.p * 100 : null;
  const per1000 = (-1000 * f.deltaPerUnit) / a.offset.dollarsPerUnit;
  return `<tr${atm ? ' class="atm"' : ""}>${base}<td><b>${cents(f.p * 100)}</b>${f.beyond ? "<small>past the last option strike</small>" : ""}</td><td>${cents(f.lo * 100)} to ${cents(f.hi * 100)}</td><td${r.buy ? ' class="hot"' : ""}>${buy === null ? "" : signed(buy)}</td><td${r.sell ? ' class="hot"' : ""}>${sell === null ? "" : signed(sell)}</td><td>${esc(offsetWords(per1000, a.offset.short))}</td>${tail}</tr>`;
}

function ladderHtml(a: AssetView, l: LadderView): string {
  const withFair = l.swingFrom !== null;
  const rows = nearRows(l, ROWS_EACH_SIDE);
  let atm: RowView | null = null;
  if (l.forward !== null) for (const r of rows) if (!atm || Math.abs(rowLevel(r) - l.forward) < Math.abs(rowLevel(atm) - l.forward)) atm = r;
  const facts: string[] = [];
  if (l.forward !== null) facts.push(`Expected at settlement <b>${num(l.forward, a.decimals)}</b>${l.read ? ` <span class="dim">from ${esc(l.read.name)}</span>` : ""}`);
  if (withFair && l.band !== null && l.forward !== null) {
    facts.push(`swing from the options settling ${et(l.swingFrom as string)}`);
    facts.push(`band ±${(l.band * 100).toFixed(2)}% of the price (±${num(l.band * l.forward, a.decimals)})${l.swingBand !== null ? ` and ±${(l.swingBand * 100).toFixed(0)}% of the swing` : ""}`);
  }
  facts.push(`taker fee ${(l.feeTheta * 100).toFixed(1).replace(/\.0$/, "")}% × price × (1 − price)`);
  if (withFair && l.moneyCostCents !== null && l.moneyCostCents >= 0.05) facts.push(`cost of money to settlement ${cents(l.moneyCostCents)} in the dollar, in the band`);
  const why = l.noFair ? `<p class="dim">${esc(l.noFair)}</p>` : withFair && l.notGraded ? `<p class="dim">${esc(l.notGraded)}</p>` : "";
  const head = withFair
    ? `<th>Level</th><th>Bid</th><th>Size</th><th>Offer</th><th>Size</th><th>Fair price</th><th>Fair band</th><th>Offer against fair, after fee</th><th>Bid against fair, after fee</th><th>Offset per 1,000 bought</th><th>Traded, 24 h</th><th>Open</th>`
    : `<th>Level</th><th>Bid</th><th>Size</th><th>Offer</th><th>Size</th><th>Traded, 24 h</th><th>Open</th>`;
  const hidden = l.rows.length - rows.length;
  return `<h3>${esc(TENOR_WORD[l.tenor])} · settles ${et(l.settlesAt)} <span class="dim">(in ${span(l.secondsLeft)})</span></h3>
<p class="dim">${facts.join(" · ")}. <span title="${esc(l.rule)}">${esc(l.event)}</span></p>${why}
<div class="tbl"><table><thead><tr>${head}</tr></thead><tbody>${rows.map((r) => ladderRow(a, l, r, r === atm, withFair)).join("")}</tbody></table></div>${hidden > 0 ? `<small>${num(hidden)} more levels further from the price are in the data.</small>` : ""}`;
}

function optionsWords(a: AssetView, operator: boolean): string {
  const o = a.options;
  if (o.state === "read") return `<span>Option quotes <b>${et(o.asOf)}</b> <small>${esc(a.optionsWhat)} · ${esc(o.label)} · ${o.expiries} expir${o.expiries === 1 ? "y" : "ies"} read · swing at the money ${(o.atmIv * 100).toFixed(1)}% a year</small></span>`;
  if (o.state === "old") return `<span>Option quotes <b class="bad">too old</b> <small>last made ${et(o.asOf)}, ${num(o.hours)} hours ago: no fair price is given</small></span>`;
  if (o.state === "failed") return `<span>Option quotes <b class="bad">not read</b> <small>${esc(operator ? o.detail : "the source did not answer on this reading")}</small></span>`;
  return `<span>Option quotes <b>none connected</b> <small>${esc(a.optionsWhat)} are what this market needs</small></span>`;
}

function assetSection(d: MacroReport, a: AssetView, n: number, operator: boolean): string {
  const ref = a.reference;
  const price = ref
    ? `<span>Price <b>${num(ref.read.price, a.decimals)}</b> <small>${esc(ref.what)} · printed ${et(ref.read.atMs)}, ${span(a.referenceAgeSec ?? 0)} ago</small></span>`
    : `<span>Price <b class="bad">not read</b> <small>the price source did not answer on this reading</small></span>`;
  const carry = ref && ref.carryPerYear !== 0 ? `<span>Carry <b>${(ref.carryPerYear * 100).toFixed(2)}%</b> a year <small>between the two nearest futures months</small></span>` : "";
  const offset = `<span>Offset <b>${esc(a.offset.short)}</b> <small>${esc(a.offset.name)} · ${esc(a.offset.per)}</small></span>`;
  const seen = new Map<Tenor, number>();
  const shown: LadderView[] = [];
  for (const l of a.ladders) {
    const k = seen.get(l.tenor) ?? 0;
    seen.set(l.tenor, k + 1);
    if (k < SHOWN_PER_TENOR) shown.push(l);
  }
  const hidden = a.ladders.length - shown.length;
  const failed = a.failed.length ? `<p class="bad">Not answering on this reading: ${a.failed.map((f) => esc(operator ? `${f.series} (${f.detail})` : f.series)).join(", ")}.</p>` : "";
  const none = !a.ladders.length && !a.failed.length ? `<p class="dim">Kalshi lists no open contract on this market right now.</p>` : "";
  return `<h2>${n} · ${esc(a.name)}</h2>
<p><b>What the contracts settle on.</b> ${esc(a.settlesOn)} <span class="dim">${esc(a.basisNote)}</span></p>
<div class="strip">${price}${carry}${optionsWords(a, operator)}${offset}</div>${failed}${none}
${shown.map((l) => ladderHtml(a, l)).join("\n")}
${hidden > 0 ? `<p class="dim">${num(hidden)} more ${esc(a.name)} ladder${hidden === 1 ? "" : "s"} settling later ${hidden === 1 ? "is" : "are"} in the data.</p>` : ""}`;
}

export function renderMacroHtml(d: MacroReport, opts: { refreshSec: number; links?: PageLink[]; operator?: boolean }): string {
  const operator = opts.operator !== false;
  const source = d.optionSource
    ? `<span>Option quotes <b>${esc(d.optionSource.label)}</b></span>`
    : `<span>Option quotes <b>none connected</b> <small>${operator ? "set MACRO_OPTIONS_TRADIER_TOKEN, or MACRO_OPTIONS_FEED_URL for a desk's own feed" : "fair prices appear on the first reading after a source is connected"}</small></span>`;
  const ladders = d.assets.reduce((n, a) => n + a.ladders.length, 0);
  const rows = d.assets.reduce((n, a) => n + a.ladders.reduce((m, l) => m + l.rows.length, 0), 0);
  const failedPrices = d.pricesFailed.length ? `<p class="bad">Prices not answering on this reading: ${d.pricesFailed.map((f) => esc(operator ? `${f.symbol} (${f.detail})` : f.symbol)).join(", ")}.</p>` : "";
  const firstAsset = d.optionSource ? 3 : 2;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="${Math.max(20, opts.refreshSec)}"><meta name="robots" content="noindex,nofollow"><title>Kalshi against futures and options</title>
<style>
:root{--ink:#111;--dim:#6b7280;--line:#e5e7eb;--k:#0a66c2;--p:#7c3aed;--m:#111;--hot:#b91c1c;--warm:#b45309;--ok:#047857}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;color:var(--ink);background:#fff}
main{max-width:1240px;margin:0 auto;padding:20px 16px 60px}h1{font-size:24px;margin:0 0 4px;letter-spacing:-.01em}h2{font-size:18px;margin:34px 0 8px}h3{font-size:15px;margin:22px 0 4px}
p{margin:6px 0}.dim{color:var(--dim)}small{color:var(--dim);font-size:12px;display:block}.lead{font-size:16px}
.strip{display:flex;flex-wrap:wrap;gap:10px 22px;margin:12px 0 4px;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:#fafafa}.strip b{font-variant-numeric:tabular-nums}.strip span{max-width:420px}
.tbl{overflow-x:auto;margin:8px 0}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;font-size:14px}th{font-weight:600;text-align:left;color:var(--dim);font-size:12px;border-bottom:1px solid var(--line);padding:6px 8px;vertical-align:bottom}
td{padding:6px 8px;border-bottom:1px solid var(--line);white-space:nowrap;vertical-align:top}td.lbl{font-weight:500}td small{display:block;color:var(--dim);font-size:11px}
.hot{color:var(--hot);font-weight:600}tr.atm td{background:#fafafa}
.note{border-left:3px solid var(--line);padding:4px 12px;color:var(--dim);font-size:13px;margin:10px 0}.note b{color:var(--ink)}.limits{padding-left:18px;font-size:13px;color:var(--dim);margin:6px 0}.limits li{margin:5px 0}.limits b{color:var(--ink)}.bad{color:var(--hot)}footer{margin-top:40px;color:var(--dim);font-size:12px;border-top:1px solid var(--line);padding-top:12px}
</style></head><body><main>
${pageLinksHtml(opts.links, "Indexes, gold, oil")}<h1>Kalshi against futures and options</h1>
<p class="lead">Kalshi's contracts on the S&amp;P 500, the Nasdaq 100, gold and WTI oil, each set against a fair price worked out from the futures price and from option quotes at each level. Live from public market data. Read-only.</p>
<div class="strip"><span>As of <b>${et(d.at)}</b> <small>one reading every ${d.intervalSec} seconds</small></span>
<span>Kalshi <b>${num(ladders)}</b> ladders <small>${num(rows)} open contracts read</small></span>
${source}
<span>Stored <b>${d.collectingSince ? `since ${et(d.collectingSince)}` : "from this reading"}</b> <small>the levels around the money every few minutes, and every run outside the band</small></span></div>
${failedPrices}
${outsideSection(d)}
${episodesSection(d)}
${d.assets.map((a, i) => assetSection(d, a, firstAsset + i, operator)).join("\n")}

<h2>${firstAsset + d.assets.length} · How to read this, and what it leaves out</h2>
<ul class="limits">
<li><b>Fair price.</b> The chance the market finishes above a level, read off option prices at that level (the slope of the call price against the strike), so the lean of the option market is in it. A bracket is the chance of finishing above its bottom less the chance of finishing above its top. One swing figure for a whole market is not used: it misprices the levels away from the money by several cents.</li>
<li><b>Fair band.</b> The price each ladder is set against printed some time ago. The fair price is worked out again with that price moved down and up by one standard move over its age, plus an allowance where the price read is not the settlement source itself. It is also worked out with the swing 3% lower and higher, plus 10% for each doubling between the life of the options read and the contract's own, since options for the close say less about a contract settling within the hour. Those allowances are set by judgment, not measured, and the stored record is there to check them. A Kalshi price is only listed when it is outside the whole band after the fee, and a price older than ${Math.round(d.maxPriceAgeSec / 60)} minutes is not graded against at all.</li>
<li><b>Cost of money.</b> The band also carries the wait: a buyer pays now for a dollar at settlement, and a seller ties up the rest of the dollar until then, both at the interest rate the option prices imply. For a contract settling this week that is nothing. For one settling next year it is several cents, and it is why a year-out bracket bid well over its fair price can still be inside the band. Interest an account earns on its Kalshi balance is not counted.</li>
<li><b>Time.</b> Markets do not move evenly through the week, so time left is counted on a market clock: an hour of the New York session counts 8, an hour of electronic trading outside it 1, an hour with the futures shut 0.1. The clock does not know holidays.</li>
<li><b>Offset.</b> The futures position that cancels the first move of the market for 1,000 contracts. A yes-or-no contract's sensitivity changes fast near its level and near its time, so the offset has to be kept up; it is where a hedge starts, not a finished one.</li>
<li><b>Kalshi prices.</b> From Kalshi's public listing, which it serves up to 15 seconds old. The largest of the rows listed in section 1 are read again from the live order book before they are listed, and each row says which read it is.</li>
<li><b>Market prices.</b> Yahoo Finance's public chart data: the indexes as they print in New York hours, futures delayed about ten minutes. A free source, good for a first look and not licensed to pass on. A desk's own feed replaces it and narrows every band.</li>
<li><b>Gold.</b> Kalshi settles on Pyth's 1-ounce gold index. The active COMEX gold future stands in for it here. The swing is taken from options on the gold fund GLD, carried over by distance from the money.</li>
<li><b>Oil.</b> Kalshi settles on the settlement price of ICE's WTI future for the month each contract names. The same month on NYMEX stands in for it. The swing is taken from options on the oil fund USO, which holds several months, so it can run under the front month's own swing.</li>
<li><b>Short contracts.</b> The swing is carried from the option expiry whose life is nearest the contract's, up to four times longer or shorter, and the band widens with the difference. Inside the last hours of a contract that is a rough guide, and a contract within five minutes of settling is shown and not graded.</li>
<li><b>Not counted.</b> The fee is Kalshi's taker fee. Fees and margin on the futures side, the cost of crossing the futures spread, and order-level fee rounding are not counted. Size is the size at the best price only.</li>
<li><b>What it is not.</b> Arithmetic over public prices. Nothing here places an order or recommends one.</li>
</ul>
<footer>Kalshi public market data · market prices from Yahoo Finance's public chart data · ${d.optionSource ? `option quotes: ${esc(d.optionSource.label)}` : "no option quotes connected"} · ${et(d.at)}</footer>
</main></body></html>`;
}
