/**
 * The reading as a page: a compact trading page in the shape of the BTC pairs page. A strip
 * with the reading's state, the Kalshi prices outside their fair band, then each market's
 * ladders as compact tables: Kalshi's book, the fair price and its band, a clean score, and
 * one Launch per ladder that hands the picked contract to the reader's engine (or opens his
 * page with it). Server-rendered; the body re-fetches itself every reading. No framework, no
 * external assets.
 *
 * What it says and does not say. It shows Kalshi prices, a fair price built from option
 * quotes, and where a Kalshi price sits outside the fair band after Kalshi's fee. It does not
 * call anything an opportunity, and with no option quotes connected it shows no fair price
 * and grades nothing. The clean score ranks how tradable a contract is and how well its fair
 * price is pinned; it is not the gap, and the page says so. No em dashes in copy.
 *
 * The page uses the stylesheet variables and class names of the BTC curve and pairs pages, so
 * the shell of a brand (brand.ts) themes it the same way.
 */

import { pageLinksHtml, type PageLink } from "../pageLinks";
import { MIN_QTY } from "./model";
import { CLEAN_BAND_CENTS, CLEAN_DEPTH, CLEAN_MIN_FAIR_CENTS, CLEAN_MIN_PICK, CLEAN_SPREAD_CENTS, nearRows, rowLevel, type AssetView, type LadderView, type MacroReport, type RowView } from "./report";
import type { Standout, Tenor } from "./types";

const esc = (s: unknown): string => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] as string);
const num = (v: number, digits = 0): string => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const cents = (v: number, digits = 1): string => `${v.toFixed(digits)}¢`;
const px = (v: number): string => (Number.isInteger(v) ? v.toFixed(0) : v.toFixed(1));
const signed = (v: number, digits = 1): string => {
  const zero = Math.abs(v) < 0.5 * 10 ** -digits;
  return `${zero ? "" : v > 0 ? "+" : "−"}${Math.abs(v).toFixed(digits)}¢`;
};
const usd = (v: number): string => `$${num(v, 2)}`;
const NY = "America/New_York";
const yearIn = (ms: number): string => new Date(ms).toLocaleString("en-US", { timeZone: NY, year: "numeric" });

/**
 * A time in New York. The year is written when it is not the year of `ref` (the reading): a
 * contract settling "Dec 31" a year out must not read as this year's.
 */
export function et(iso: string | number, ref?: string | number, withDay = true): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso);
  const refMs = ref === undefined ? Date.now() : new Date(ref).getTime();
  const year = withDay && Number.isFinite(refMs) && yearIn(d.getTime()) !== yearIn(refMs);
  return `${d.toLocaleString("en-US", { timeZone: NY, ...(withDay ? { weekday: "short", month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) } : {}), hour: "numeric", minute: "2-digit" })} ET`;
}

/** A length of time in the largest unit that reads well. */
export function span(sec: number): string {
  if (sec < 90) return `${Math.max(0, Math.round(sec))} seconds`;
  if (sec < 5400) return `${Math.round(sec / 60)} minutes`;
  if (sec < 48 * 3600) return `${(sec / 3600).toFixed(1)} hours`;
  return `${(sec / 86400).toFixed(1)} days`;
}

/** Contracts at a price. Kalshi sizes can be a fraction of a contract, so a small size is written with its fraction and never rounded to 0. */
export function sizeWords(qty: number): string {
  if (!(qty > 0)) return "0";
  if (qty < MIN_QTY) return "under 1";
  return qty < 10 && !Number.isInteger(qty) ? num(qty, 1) : num(Math.round(qty));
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

/** What a Launch that sends one named contract carries beside it. */
const launchCell = (ticker: string): string =>
  `<td class="act"><button type="button" class="go sm" data-ticker="${esc(ticker)}" title="hand this contract, with its fair price and offset, to your engine">Launch</button><small class="status" data-status="t:${esc(ticker)}"></small></td>`;

function standoutRow(d: MacroReport, s: Standout): string {
  const a = d.assets.find((x) => x.id === s.asset);
  const short = a?.offset.short ?? "";
  const act = s.side === "buy" ? `Yes offered at <b>${cents(s.priceCents)}</b>` : `Yes bid at <b>${cents(s.priceCents)}</b>`;
  return `<tr><td class="lbl"><b>${esc(s.label)}</b><small>${esc(a?.name ?? s.asset)} · settles ${et(s.settlesAt, d.at)}</small></td><td>${act}<small>${s.side === "buy" ? "under the band" : "over the band"} · ${sizeWords(s.qty)} at that price</small></td><td>${cents(s.fairCents)}<small>band ${cents(s.bandLoCents)} to ${cents(s.bandHiCents)} · fee ${cents(s.feeCents, 2)}</small></td><td class="hot">${cents(s.pastBandCents)}<small>${usd(s.dollarsAtSize)} at that size</small></td><td>${esc(offsetWords(s.offsetPer1000, short))}<small>per 1,000 contracts</small></td><td>${s.confirmed ? "live order book" : "listing"}<small>${s.confirmed ? "read again before it was listed" : "up to 15 s old"}</small></td>${launchCell(s.ticker)}</tr>`;
}

/** Why nothing is graded on a reading that has fair prices, in one sentence; null when something is. */
function notGradedWhy(d: MacroReport): string | null {
  const withFair = d.assets.flatMap((a) => a.ladders).filter((l) => l.swingFrom !== null);
  if (!withFair.length || withFair.some((l) => l.notGraded === null)) return null;
  const oldest = Math.max(0, ...d.assets.map((a) => a.referenceAgeSec ?? 0));
  if (oldest > d.maxPriceAgeSec) {
    return `The prices the ladders are set against last printed up to ${span(oldest)} ago, and a price older than ${Math.round(d.maxPriceAgeSec / 60)} minutes is not graded against: with a market shut, a gap to its last print says nothing. The fair prices are as of that print, and grading starts again on the first reading after the market prints.`;
  }
  return `Each ladder says why under its heading. Grading starts again on the first reading that clears it.`;
}

function outsideSection(d: MacroReport): string {
  const head = `<div class="h"><h2>Outside the fair band after fees <span class="meta">an offer under the band or a bid over it, by at least ${cents(d.minPastBandCents)} after Kalshi's taker fee · largest dollars at the size on the book first</span></h2></div>`;
  if (!d.optionSource) {
    return `<section data-part="outside">${head}<div class="note"><b>No fair prices yet, so nothing is graded.</b> A fair price here is built from option quotes at each level, and no source of option quotes is connected. What shows below is real and live: every Kalshi ladder with its prices and sizes, the price each is set against, and how old that price is.</div></section>`;
  }
  const graded = d.assets.some((a) => a.ladders.some((l) => l.swingFrom !== null));
  if (!graded) return `<section data-part="outside">${head}<div class="note">No fair price could be built on this reading, so nothing is graded. Each market below says why.</div></section>`;
  const why = notGradedWhy(d);
  if (why) return `<section data-part="outside">${head}<div class="note"><b>Nothing is graded on this reading.</b> ${why}</div></section>`;
  if (!d.standouts.length) return `<section data-part="outside">${head}<div class="note"><b>Nothing stands outside its band after fees on this reading.</b></div></section>`;
  const shown = d.standouts.slice(0, 25);
  const more = d.standouts.length > shown.length ? `<p class="dim">${num(d.standouts.length - shown.length)} more are in the data.</p>` : "";
  return `<section data-part="outside">${head}<div class="tbl"><table><thead><tr><th>Contract</th><th>Kalshi</th><th>Fair price</th><th>Outside the band by<br><small>after the fee</small></th><th>Offset</th><th>Kalshi read</th><th class="act"></th></tr></thead><tbody>${shown.map((s) => standoutRow(d, s)).join("")}</tbody></table></div>${more}</section>`;
}

function episodesSection(d: MacroReport): string {
  if (!d.optionSource) return "";
  const e = d.episodes;
  const since = d.collectingSince ? ` Counted since ${et(d.collectingSince, d.at)}.` : "";
  const lead =
    e.count === 0
      ? `No run of two readings or more has ended in the last 24 hours.${e.open ? ` ${num(e.open)} going on now.` : ""}${since}`
      : `<b>${num(e.count)}</b> run${e.count === 1 ? "" : "s"} of two readings or more ended in the last 24 hours. Half lasted ${span(e.medianSeconds ?? 0)} or less; the longest lasted ${span(e.longestSeconds ?? 0)}.${e.open ? ` ${num(e.open)} going on now.` : ""}${since}`;
  const rows = e.latest
    .map((x) => {
      const a = d.assets.find((y) => y.id === x.asset);
      return `<tr><td class="lbl"><b>${esc(x.label)}</b><small>${esc(a?.name ?? x.asset)} · ${esc(x.ticker)}</small></td><td>${x.side === "buy" ? "Offer under the band" : "Bid over the band"}</td><td>${et(x.startedAt, d.at)}</td><td>${span(x.seconds)}<small>${num(x.cycles)} readings</small></td><td>${cents(x.peakPastBandCents)}</td><td>${sizeWords(x.minQty)}</td></tr>`;
    })
    .join("");
  const table = rows ? `<div class="tbl"><table><thead><tr><th>Contract</th><th>What stood out</th><th>From</th><th>Lasted</th><th>Most it was outside by</th><th>Least size on the book</th></tr></thead><tbody>${rows}</tbody></table></div>` : "";
  return `<section data-part="runs"><p class="epi">How long they last: ${lead}<small>A run is one contract outside its band on the same side, reading after reading (one reading every ${d.intervalSec} seconds). It says how long a price stood, which is what decides whether an order can reach it.</small></p>${table}</section>`;
}

/** One side of Kalshi's book: the price, dimmed when less than one contract stands behind it. */
function sideWords(priceCents: number, qty: number, has: boolean): { price: string; size: string } {
  if (!has) return { price: "–", size: "–" };
  const thin = qty < MIN_QTY;
  return { price: thin ? `<span class="dim">${px(priceCents)}</span>` : `<b>${px(priceCents)}</b>`, size: thin ? "no size" : sizeWords(qty) };
}

function kalshiCell(r: RowView): string {
  const bid = sideWords(r.bidCents, r.bidQty, r.bidCents > 0);
  const ask = sideWords(r.askCents, r.askQty, r.askCents < 100);
  return `<td>${bid.price} / ${ask.price}<small>${bid.size} × ${ask.size}</small></td>`;
}

function cleanCell(l: LadderView, r: RowView): string {
  if (r.clean !== null) {
    const cls = r.clean >= 70 ? "ok" : r.clean >= CLEAN_MIN_PICK ? "warm" : "hot";
    const band = r.fair ? (r.fair.hi - r.fair.lo) * 100 : 0;
    return `<td><b class="${cls} big">${r.clean}</b><small>spread ${cents(r.askCents - r.bidCents, r.askCents - r.bidCents < 10 && !Number.isInteger(r.askCents - r.bidCents) ? 1 : 0)} · ${sizeWords(Math.min(r.bidQty, r.askQty))} deep · band ${cents(band)} wide</small></td>`;
  }
  let why = "no fair price";
  if (r.fair) {
    const fairCents = r.fair.p * 100;
    if (l.notGraded !== null) why = "not graded on this reading";
    else if (!(r.bidCents > 0 && r.askCents < 100)) why = "not two-sided";
    else if (r.bidQty < MIN_QTY || r.askQty < MIN_QTY) why = "no size on one side";
    else if (fairCents < CLEAN_MIN_FAIR_CENTS || fairCents > 100 - CLEAN_MIN_FAIR_CENTS) why = `fair price within ${CLEAN_MIN_FAIR_CENTS}¢ of the end`;
    else why = "not scored";
  }
  return `<td class="dim">–<small>${why}</small></td>`;
}

/** A side of a row stands outside its band by at least what the page lists: the row is marked the same way the list at the top is made. */
const listed = (s: Standout | null, min: number): boolean => s !== null && s.pastBandCents >= min;

function ladderRow(a: AssetView, l: LadderView, r: RowView, atm: boolean, withFair: boolean, best: boolean, min: number): string {
  const under = listed(r.buy, min);
  const over = listed(r.sell, min);
  const lbl = `<td class="lbl"><b>${esc(r.label)}</b><small>${[atm ? "at the money" : "", best ? '<span class="ok">cleanest</span>' : ""].filter(Boolean).join(" · ")}</small></td>`;
  const tail = `<td>${num(r.volume24h)}<small>${num(r.openInterest)} open</small></td>`;
  const cls = [atm ? "atm" : "", best ? "best" : ""].filter(Boolean).join(" ");
  if (!withFair) return `<tr${cls ? ` class="${cls}"` : ""}>${lbl}${kalshiCell(r)}${tail}</tr>`;
  const f = r.fair;
  const attrs = `${cls ? ` class="${cls}"` : ""} data-id="${esc(r.ticker)}" data-label="${esc(r.label)}${under || over ? " · outside the band" : l.notGraded !== null ? " · not graded" : ""}"`;
  if (!f) return `<tr${attrs} data-nolaunch>${lbl}${kalshiCell(r)}<td colspan="5" class="dim">no fair price<small>past the last option strike read</small></td>${tail}<td class="act"></td></tr>`;
  const fee = (p: number): number => {
    const x = p / 100;
    return Math.ceil(l.feeTheta * x * (1 - x) * 100 * 1000) / 1000;
  };
  const buy = r.askCents < 100 && r.askQty >= MIN_QTY ? f.p * 100 - r.askCents - fee(r.askCents) : null;
  const sell = r.bidCents > 0 && r.bidQty >= MIN_QTY ? r.bidCents - fee(r.bidCents) - f.p * 100 : null;
  const per1000 = (-1000 * f.deltaPerUnit) / a.offset.dollarsPerUnit;
  return `<tr${attrs}>${lbl}${kalshiCell(r)}<td><b>${cents(f.p * 100)}</b><small>band ${cents(f.lo * 100)} to ${cents(f.hi * 100)}</small></td><td${under ? ' class="hot"' : ""}>${buy === null ? "–" : signed(buy)}${under ? "<small>under the band</small>" : ""}</td><td${over ? ' class="hot"' : ""}>${sell === null ? "–" : signed(sell)}${over ? "<small>over the band</small>" : ""}</td>${cleanCell(l, r)}<td>${esc(offsetWords(per1000, a.offset.short))}</td>${tail}<td class="act"><button type="button" class="use" data-id="${esc(r.ticker)}" data-ladder="${esc(l.event)}" title="make this the contract the Launch button sends">use</button></td></tr>`;
}

/** Why a ladder has nothing for Launch to send by default. */
function noPickReason(l: LadderView): string {
  if (l.swingFrom === null) return "no fair price on this ladder";
  if (l.notGraded !== null) return "not graded on this reading";
  if (l.rows.some((r) => r.clean !== null)) return `no contract scores ${CLEAN_MIN_PICK} or more: press use on a row to send it`;
  return "no contract two-sided with size";
}

function ladderHtml(d: MacroReport, a: AssetView, l: LadderView): string {
  const withFair = l.swingFrom !== null;
  const rows = nearRows(l, ROWS_EACH_SIDE);
  // the picked and the cleanest rows are always on the page
  for (const t of [l.pick, l.cleanest]) {
    const r = t ? l.rows.find((x) => x.ticker === t) : undefined;
    if (r && !rows.includes(r)) rows.push(r);
  }
  rows.sort((x, y) => l.rows.indexOf(x) - l.rows.indexOf(y));
  let atm: RowView | null = null;
  if (l.forward !== null) for (const r of rows) if (!atm || Math.abs(rowLevel(r) - l.forward) < Math.abs(rowLevel(atm) - l.forward)) atm = r;
  const facts: string[] = [];
  if (l.forward !== null) facts.push(`expected at settlement <b>${num(l.forward, a.decimals)}</b>${l.read ? ` from ${esc(l.read.name)}` : ""}`);
  if (l.kalshiMiddle !== null) facts.push(`Kalshi's own prices put the middle at ${num(l.kalshiMiddle, a.decimals)}`);
  if (withFair && l.band !== null && l.forward !== null) {
    facts.push(`swing from the options settling ${et(l.swingFrom as string, d.at)}${l.optionsMorning ? ", which settle on that morning's opening prices and not at the close this contract names" : ""}${l.optionsAsOf ? `, quoted ${et(l.optionsAsOf, d.at)}` : ""}`);
    facts.push(`band ±${(l.band * 100).toFixed(2)}% of the price (±${num(l.band * l.forward, a.decimals)})${l.swingBand !== null ? ` and ±${(l.swingBand * 100).toFixed(0)}% of the swing` : ""}`);
  }
  facts.push(`taker fee ${(l.feeTheta * 100).toFixed(1).replace(/\.0$/, "")}% × price × (1 − price)`);
  if (withFair && l.moneyCostCents !== null && l.moneyCostCents >= 0.05) facts.push(`cost of money to settlement ${cents(l.moneyCostCents)} in the dollar, in the band`);
  const why = l.noFair ? `<p class="warn">${esc(l.noFair)}</p>` : withFair && l.notGraded ? `<p class="warn">${esc(l.notGraded)}</p>` : "";
  const head = withFair
    ? `<th>Level</th><th>Kalshi<br><small>Yes bid / offer · size</small></th><th>Fair price<br><small>and its band</small></th><th>Buy at the offer<br><small>against fair, after fee</small></th><th>Sell at the bid<br><small>against fair, after fee</small></th><th>Clean<br><small>0 to 100</small></th><th>Offset<br><small>per 1,000 bought</small></th><th>Traded, 24 h</th><th class="act"></th>`
    : `<th>Level</th><th>Kalshi<br><small>Yes bid / offer · size</small></th><th>Traded, 24 h</th>`;
  const hidden = l.rows.length - rows.length;
  const pick = l.pick ? l.rows.find((r) => r.ticker === l.pick) : undefined;
  const pickWords = pick ? `${pick.label}${listed(pick.buy, d.minPastBandCents) || listed(pick.sell, d.minPastBandCents) ? " · outside the band" : " · cleanest"}` : noPickReason(l);
  const launch = withFair
    ? `<div class="launch"><button type="button" class="go" data-ladder="${esc(l.event)}"${l.pick ? "" : " disabled"}>Launch</button><span class="picklabel">${esc(pickWords)}</span><small class="status" data-status="${esc(l.event)}"></small></div>`
    : "";
  const best = d.cleanest?.ticker ?? null;
  return `<section data-ladder="${esc(l.event)}" data-pick="${esc(l.pick ?? "")}"><div class="h"><h3>${esc(TENOR_WORD[l.tenor])} · settles ${et(l.settlesAt, d.at)} <span class="meta">in ${span(l.secondsLeft)} · <span title="${esc(l.rule)}">${esc(l.event)}</span></span></h3>${launch}</div>
<p class="facts">${facts.join(" · ")}.</p>${why}
<div class="tbl"><table><thead><tr>${head}</tr></thead><tbody>${rows.map((r) => ladderRow(a, l, r, r === atm, withFair, best !== null && r.ticker === best, d.minPastBandCents)).join("")}</tbody></table></div>${hidden > 0 ? `<small>${num(hidden)} more levels further from the price are in the data.</small>` : ""}</section>`;
}

function optionsWords(d: MacroReport, a: AssetView, operator: boolean): string {
  const o = a.options;
  if (o.state === "read") return `<span>Option quotes <b>${et(o.asOf, d.at)}</b><small>${esc(a.optionsWhat)} · ${o.expiries} expir${o.expiries === 1 ? "y" : "ies"} read · swing at the money ${(o.atmIv * 100).toFixed(1)}% a year</small></span>`;
  if (o.state === "old") return `<span>Option quotes <b class="bad">too old</b><small>last made ${et(o.asOf, d.at)}, ${num(o.hours)} hours ago: no fair price is given</small></span>`;
  if (o.state === "failed") return `<span>Option quotes <b class="bad">not read</b><small>${esc(operator ? o.detail : "the source did not answer on this reading")}</small></span>`;
  return `<span>Option quotes <b>none connected</b><small>${esc(a.optionsWhat)} are what this market needs</small></span>`;
}

function assetSection(d: MacroReport, a: AssetView, operator: boolean): string {
  const ref = a.reference;
  const price = ref
    ? `<span>Price <b>${num(ref.read.price, a.decimals)}</b><small>${esc(ref.what)} · printed ${et(ref.read.atMs, d.at)}, ${span(a.referenceAgeSec ?? 0)} ago</small></span>`
    : `<span>Price <b class="bad">not read</b><small>the price source did not answer on this reading</small></span>`;
  const carry = ref && ref.carryPerYear !== 0 ? `<span>Carry <b>${(ref.carryPerYear * 100).toFixed(2)}%</b> a year<small>between the two nearest futures months</small></span>` : "";
  const offset = `<span>Offset <b>${esc(a.offset.short)}</b><small>${esc(a.offset.name)} · ${esc(a.offset.per)}</small></span>`;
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
  return `<div class="market"><h2>${esc(a.name)} <span class="meta">settles on: ${esc(a.settlesOn)} ${esc(a.basisNote)}</span></h2>
<div class="strip">${price}${carry}${optionsWords(d, a, operator)}${offset}</div>${failed}${none}
${shown.map((l) => ladderHtml(d, a, l)).join("\n")}
${hidden > 0 ? `<p class="dim">${num(hidden)} more ${esc(a.name)} ladder${hidden === 1 ? "" : "s"} settling later ${hidden === 1 ? "is" : "are"} in the data.</p>` : ""}</div>`;
}

/** The part of the page that changes every reading. */
export function renderMacroBody(d: MacroReport, opts: { operator?: boolean } = {}): string {
  const operator = opts.operator !== false;
  const ladders = d.assets.reduce((n, a) => n + a.ladders.length, 0);
  const rows = d.assets.reduce((n, a) => n + a.ladders.reduce((m, l) => m + l.rows.length, 0), 0);
  const rate = d.moneyRate ? `interest rate ${(d.moneyRate.perYear * 100).toFixed(1)}% a year, read off the ${esc(d.moneyRate.market)} options settling ${et(d.moneyRate.expiry, d.at)}` : "";
  const source = d.optionSource
    ? `<span>Option quotes <b>${esc(d.optionSource.label)}</b>${rate ? `<small>${rate}</small>` : ""}</span>`
    : `<span>Option quotes <b>none connected</b><small>${operator ? "set MACRO_OPTIONS_TRADIER_TOKEN, or MACRO_OPTIONS_FEED_URL for a desk's own feed" : "fair prices appear on the first reading after a source is connected"}</small></span>`;
  const best = d.cleanest;
  const bestAsset = best ? d.assets.find((a) => a.id === best.asset) : undefined;
  const cleanest = best
    ? `<span>Cleanest now <b>${esc(best.label)}</b><small>${esc(bestAsset?.name ?? best.asset)} · settles ${et(best.settlesAt, d.at)} · score ${best.score}</small></span>`
    : `<span>Cleanest now <b>–</b><small>${!d.optionSource ? "scored once fair prices show" : notGradedWhy(d) ? "nothing is graded on this reading" : d.assets.some((a) => a.ladders.some((l) => l.rows.some((r) => r.clean !== null))) ? `no contract scores ${CLEAN_MIN_PICK} or more` : "no contract two-sided with size and a fair price"}</small></span>`;
  const outside = d.optionSource ? `<span>Outside the band <b${d.standouts.length ? ' class="hot"' : ""}>${num(d.standouts.length)}</b><small>after fees, by at least ${cents(d.minPastBandCents)}</small></span>` : "";
  const failedPrices = d.pricesFailed.length ? `<p class="bad">Prices not answering on this reading: ${d.pricesFailed.map((f) => esc(operator ? `${f.symbol} (${f.detail})` : f.symbol)).join(", ")}.</p>` : "";
  return `<div class="strip"><span>As of <b>${et(d.at, d.at)}</b><small>Kalshi: ${num(ladders)} ladders, ${num(rows)} open contracts read</small></span>${cleanest}${outside}${source}<span class="right"><small>refresh ${d.intervalSec}s · stored ${d.collectingSince ? `since ${et(d.collectingSince, d.at)}` : "from this reading"}</small></span></div>
${failedPrices}
${outsideSection(d)}
${episodesSection(d)}
${d.assets.map((a) => assetSection(d, a, operator)).join("\n")}`;
}

/** What Launch and Test say when the browser got no answer from the address in the Engine box (the browser gives one word for every cause). */
export const LAUNCH_NO_ANSWER =
  "no answer from the engine address. This page is working. The address in the Engine box has to be an engine you run, reachable from this browser, that accepts a POST from a web page (CORS). Or choose open.";

export interface MacroPageOptions {
  refreshSec: number;
  links?: PageLink[];
  operator?: boolean;
  /** where the page is mounted, for the calls its own script makes */
  base?: string;
  /** the key those calls carry, when the mount needs one */
  token?: string;
  launchUrl?: string;
  launchMode?: "send" | "open";
}

export function renderMacroHtml(d: MacroReport, opts: MacroPageOptions): string {
  const operator = opts.operator !== false;
  const base = (opts.base ?? "").replace(/\/$/, "");
  const q = opts.token ? `?k=${encodeURIComponent(opts.token)}&` : "?";
  const mode = opts.launchMode === "open" ? "open" : "send";
  const api = operator
    ? `<p><code>GET ${esc(base)}/api/outside</code> every contract outside its band, as launch payloads · <code>GET ${esc(base)}/api/row?ticker=&lt;Kalshi ticker&gt;</code> one contract · <code>GET ${esc(base)}/api/report</code> every ladder · <code>GET ${esc(base)}/api/episodes</code> the runs kept${opts.token ? " (add <code>k=</code> the token to each)" : ""}.</p>`
    : `<p><code>GET ${esc(base)}/api/outside</code> every contract outside its band, as launch payloads · <code>GET ${esc(base)}/api/row?ticker=&lt;Kalshi ticker&gt;</code> one contract (add <code>k=</code> this page's key to each).</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Kalshi against futures and options</title>
<style>
:root{--ink:#111;--dim:#6b7280;--line:#e5e7eb;--k:#0a66c2;--p:#7c3aed;--m:#111;--hot:#b91c1c;--warm:#b45309;--ok:#047857;--best:#f0fdf4;--pick:#eff6ff}
*{box-sizing:border-box}body{margin:0;font:14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;color:var(--ink);background:#fff}
main{max-width:1240px;margin:0 auto;padding:14px 16px 40px}header{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap}h1{font-size:18px;margin:0;letter-spacing:-.01em}h1 small{display:inline;color:var(--dim);font-weight:400;font-size:13px;margin-left:8px}
.h{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap;margin:18px 0 4px}h2{font-size:16px;margin:0}h3{font-size:14px;margin:0}.market{margin-top:30px;border-top:1px solid var(--line);padding-top:14px}.meta{font-size:12px;font-weight:400;color:var(--dim);margin-left:8px}
.launch{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.launch .picklabel{font-size:13px;font-variant-numeric:tabular-nums}.launch small{display:inline;min-width:120px}
p{margin:6px 0}.dim{color:var(--dim)}small{color:var(--dim);font-size:11px;display:block}.warn{color:var(--warm);font-size:12px;margin:4px 0}.facts{font-size:12px;color:var(--dim);margin:2px 0 4px}.facts b{color:var(--ink)}
.strip{display:flex;flex-wrap:wrap;gap:8px 22px;align-items:flex-start;margin:10px 0 2px;padding:8px 12px;border:1px solid var(--line);border-radius:8px;background:#fafafa}.strip b{font-variant-numeric:tabular-nums;font-size:15px}.strip span{max-width:400px}.strip .right{margin-left:auto}.strip .right small{display:inline}
.tbl{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th{font-weight:600;text-align:left;color:var(--dim);font-size:11px;border-bottom:1px solid var(--line);padding:4px 8px;vertical-align:bottom;white-space:nowrap}
td{padding:6px 8px;border-bottom:1px solid var(--line);white-space:nowrap;vertical-align:top}td.lbl b{font-size:14px}td small{white-space:normal;max-width:230px}tr.atm td{background:#fafafa}tr.best td{background:var(--best)}tr.picked td{background:var(--pick)}tr.picked td.lbl b{color:var(--k)}
.big{font-size:17px}.hot{color:var(--hot);font-weight:600}.warm{color:var(--warm)}.ok{color:var(--ok)}.bad{color:var(--hot)}
.epi{font-size:12px;margin:10px 0 0;font-variant-numeric:tabular-nums}.epi small{margin-top:1px}
.note{border-left:3px solid var(--line);padding:4px 12px;color:var(--dim);font-size:13px;margin:8px 0}.note b{color:var(--ink)}
td.act{text-align:right}.go{background:var(--k);color:#fff;border:0;border-radius:7px;padding:7px 16px;font:600 13px inherit;cursor:pointer}.go.sm{padding:5px 11px;font-size:12px}.go:hover{filter:brightness(1.08)}.go:disabled{opacity:.5;cursor:default}.use{background:#fff;color:var(--k);border:1px solid var(--line);border-radius:7px;padding:5px 9px;font:500 12px inherit;cursor:pointer}tr.picked .use{background:var(--k);color:#fff;border-color:var(--k)}
details{margin:22px 0 0;font-size:12px;color:var(--dim)}summary{cursor:pointer;color:var(--k)}details p{margin:6px 0}details code{background:#f3f4f6;padding:1px 5px;border-radius:4px;color:var(--ink)}
.engine{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0}.engine input[type=url]{flex:1;min-width:260px;font:13px inherit;padding:6px 8px;border:1px solid var(--line);border-radius:6px}.engine button{font:500 12px inherit;padding:6px 10px;border:1px solid var(--line);border-radius:6px;background:#fff;cursor:pointer}.engine label.mode{display:inline-flex;align-items:center;gap:4px;color:var(--ink)}
.limits{padding-left:18px;margin:6px 0}.limits li{margin:4px 0}.limits b{color:var(--ink)}footer{margin-top:18px;color:var(--dim);font-size:11px}
@media (max-width:760px){td.lbl,th:first-child{position:sticky;left:0;background:#fff;z-index:1}td.act,th.act{position:sticky;right:0;background:#fff;z-index:1;box-shadow:-6px 0 8px -6px rgba(0,0,0,.15)}tr.atm td.lbl,tr.atm td.act{background:#fafafa}tr.best td.lbl,tr.best td.act{background:var(--best)}tr.picked td.lbl,tr.picked td.act{background:var(--pick)}td small{white-space:nowrap;max-width:none}td.lbl small{white-space:normal;max-width:90px}.h{align-items:flex-start}}
</style></head><body><main>
${pageLinksHtml(opts.links, "Indexes, gold, oil")}<header><h1>Indexes, gold, oil <small>Kalshi against futures and options · S&amp;P 500, Nasdaq 100, gold, WTI oil · read-only</small></h1><span class="dim" style="font-size:12px">Launch hands the picked contract to your engine; nothing here places an order.</span></header>
<div id="body">${renderMacroBody(d, { operator })}</div>
<details><summary>Engine endpoint, the API, and how to read this</summary>
<div class="engine"><label for="engine">Engine</label><input id="engine" type="url" placeholder="https://your-engine.example/kalshi-fair" value="${esc(opts.launchUrl ?? "")}"><label class="mode"><input type="radio" name="mode" value="send"${mode === "send" ? " checked" : ""}> send (POST JSON)</label><label class="mode"><input type="radio" name="mode" value="open"${mode === "open" ? " checked" : ""}> open (your page, contract in the URL)</label><button type="button" id="engine-save">Save</button><button type="button" id="engine-test">Test</button><span id="engine-status"></span></div>
<p>One Launch per ladder, and one beside every contract outside its band. A ladder's Launch sends its picked contract: the largest one outside its band when there is one, the cleanest contract when there is not and one scores ${CLEAN_MIN_PICK} or more, or the row whose <code>use</code> you pressed. <b>send</b> does <code>POST</code> with JSON <code>{ type: "atticus.kalshi_fair", version: 1, at, market, ticker, event, label, settlesAt, kalshi, reference, fair, graded, notGraded, clean, outside, offset }</code>: <code>kalshi</code> the bid, offer, sizes, fee coefficient and whether the live order book was read; <code>reference</code> the price read, when it printed and the value expected at settlement; <code>fair</code> the fair price and its band in cents, the swing used, the option expiry it came from and when those quotes were made; <code>graded</code> false when the fair price is shown and not graded against, with <code>notGraded</code> saying why; <code>clean</code> the score; <code>outside</code> what stands outside the band after the fee, with the size and dollars; <code>offset</code> the futures contract and how many cancel the first move of 1,000 contracts bought. Test sends <code>{ type: "atticus.kalshi_fair.ping" }</code>. The endpoint must allow cross-origin POST from this page. <b>open</b> opens your URL in a new tab with <code>atticus=kalshi_fair&amp;ticker=&amp;event=&amp;settlesAt=&amp;market=&amp;src=&lt;this page's /api/row URL for it&gt;</code> (add this page's key to <code>src</code> if it has one); your page pulls the JSON from <code>src</code>.</p>
${api}
<ul class="limits">
<li><b>Fair price.</b> The chance the market finishes above a level, read off option prices at that level (the slope of the call price against the strike), so the lean of the option market is in it. A bracket is the chance of finishing above its bottom less the chance of finishing above its top. One swing figure for a whole market is not used: it misprices the levels away from the money by several cents.</li>
<li><b>Reading the option quotes.</b> A fair price is a slope and a bracket is a change in slope, so noise in the quotes is magnified. Each strike counts by how tight its quote is. Near the money the put and the call at a strike are joined, so there is no step where one hands over to the other. The swings are smoothed over as few strikes as the quotes allow: a third of one standard move where quotes are tight, up to one and a half where they are wide, and a strike far off the curve its neighbours make is left out.</li>
<li><b>Fair band.</b> The price each ladder is set against printed some time ago. The fair price is worked out again with that price moved down and up by one standard move over its age, plus an allowance where the price read is not the settlement source itself. It is also worked out with the swing 3% lower and higher, plus 10% for each doubling between the life of the options read and the contract's own, plus 6% for each full trading day since the option quotes were made (by the square root of that time). Those allowances are set by judgment, not measured, and the stored record is there to check them. A Kalshi price is only listed when it is outside the whole band after the fee.</li>
<li><b>What is not graded.</b> A price older than ${Math.round(d.maxPriceAgeSec / 60)} minutes is not graded against. In New York trading hours (9:30 AM to 4 PM on a weekday) option quotes older than ${Math.round(d.maxOptionAgeSec / 60)} minutes are not graded against either: the options are trading, so old quotes mean the source has stopped. Out of those hours the last session's quotes are all there is, and the band widens with their age instead. A contract within five minutes of settling is shown and not graded. A ladder that is not graded says why under its heading.</li>
<li><b>Cost of money.</b> The band also carries the wait: a buyer pays now for a dollar at settlement, and a seller ties up the rest of the dollar until then. One interest rate is used for the whole reading, read off the longest-dated index options that were read (call minus put at each strike gives it): options with days to run cannot tell 3% from 6%. For a contract settling this week the cost is nothing. For one settling next year it is several cents, and it is why a year-out bracket bid well over its fair price can still be inside the band. Interest an account earns on its Kalshi balance is not counted.</li>
<li><b>Time.</b> Markets do not move evenly through the week, so time left is counted on a market clock: an hour of the New York session counts 8, an hour of electronic trading outside it 1, an hour with the futures shut 0.1. The clock does not know holidays.</li>
<li><b>Hourly contracts.</b> There is no option expiry on the hour, so an hourly contract is set against the options for that day's close, down to five minutes before it settles. The band widens with the difference: 10% of the swing for each doubling, up to 75%. Near its time that makes a wide band, which is the honest answer: the fair price is a guide there, and only a large gap stands outside it.</li>
<li><b>Clean.</b> 35% how tight Kalshi's book is (a ${CLEAN_SPREAD_CENTS}¢ spread scores nothing), 30% the size at the thinner of its best bid and offer (${num(CLEAN_DEPTH)} contracts scores full), 35% how narrow the fair band is (${CLEAN_BAND_CENTS}¢ wide scores nothing). Scored only on a ladder graded on this reading, for a contract with at least one contract on both sides and a fair price between ${CLEAN_MIN_FAIR_CENTS}¢ and ${100 - CLEAN_MIN_FAIR_CENTS}¢. A contract scoring under ${CLEAN_MIN_PICK} is not marked cleanest and is not what Launch sends by default; its <code>use</code> button still sends it. It ranks how tradable a contract is and how well its fair price is pinned. It is not the gap: the two columns against fair and the list at the top carry that.</li>
<li><b>Offset.</b> The futures position that cancels the first move of the market for 1,000 contracts. A yes-or-no contract's sensitivity changes fast near its level and near its time, so the offset has to be kept up; it is where a hedge starts, not a finished one.</li>
<li><b>Kalshi prices and sizes.</b> From Kalshi's public listing, which it serves up to 15 seconds old. The largest of the contracts outside their band are read again from the live order book before they are listed, and each says which read it is. Kalshi sizes can be a fraction of a contract: a price with less than one contract behind it is shown dimmed, marked "no size", and is not counted as a price.</li>
<li><b>Market prices.</b> Yahoo Finance's public chart data: the indexes as they print in New York hours, futures delayed about ten minutes. A free source, good for a first look and not licensed to pass on. A desk's own feed replaces it and narrows every band.</li>
<li><b>Gold.</b> Kalshi settles on Pyth's 1-ounce gold index, which follows the active COMEX gold future, financing included; that future stands in for it here. Because it is a stand-in, each gold ladder is checked against where Kalshi's own prices put the middle of the market, and is not graded when the two sit further apart than the stand-in's allowance plus a tenth of one standard move. The swing is taken from options on the gold fund GLD, carried over by distance from the money. Those options carry their own lean, so a whole gold ladder can sit a cent or two to one side of Kalshi's prices without any one contract standing outside its band.</li>
<li><b>Oil.</b> Kalshi settles on the settlement price of ICE's WTI future for the month each contract names. The same month on NYMEX stands in for it. The swing is taken from options on the oil fund USO, which holds several months, so it can run under the front month's own swing.</li>
<li><b>Options that settle in the morning.</b> Where the only index options for a date settle on that morning's opening prices and not at the 4 PM close a contract names, the ladder says so. Over a year the difference is small against the band; it is said so the two are not taken for the same instant.</li>
<li><b>Not counted.</b> The fee is Kalshi's taker fee. Fees and margin on the futures side, the cost of crossing the futures spread, and order-level fee rounding are not counted. Size is the size at the best price only.</li>
<li><b>What it is not.</b> Arithmetic over public prices. Nothing here places an order or recommends one.</li>
</ul>
<footer>Kalshi public market data · market prices from Yahoo Finance's public chart data · ${d.optionSource ? `option quotes: ${esc(d.optionSource.label)}` : "no option quotes connected"}</footer>
</details>
</main>
<script>
(function(){
  var BASE=${JSON.stringify(base)},Q=${JSON.stringify(q)},every=${Math.max(20, opts.refreshSec)}*1000,body=document.getElementById('body');
  var KEY='atticus.indexes.engine',MKEY='atticus.indexes.mode',input=document.getElementById('engine'),estat=document.getElementById('engine-status');
  var picks={};
  var saved=null,savedMode=null;try{saved=localStorage.getItem(KEY);savedMode=localStorage.getItem(MKEY)}catch(e){}
  if(saved)input.value=saved;
  if(savedMode==='send'||savedMode==='open'){var r=document.querySelector('input[name=mode][value='+savedMode+']');if(r)r.checked=true}
  function engine(){return (input.value||'').trim()}
  function mode(){var m=document.querySelector('input[name=mode]:checked');return m&&m.value==='open'?'open':'send'}
  function q(s){return '"'+String(s).replace(/"/g,'')+'"'}
  function applyPicks(){body.querySelectorAll('section[data-ladder]').forEach(function(sec){
    var h=sec.getAttribute('data-ladder'),id=picks[h],row=id?sec.querySelector('tr[data-id='+q(id)+']'):null;
    if(row&&row.hasAttribute('data-nolaunch'))row=null;
    if(!row){id=sec.getAttribute('data-pick')||'';row=id?sec.querySelector('tr[data-id='+q(id)+']'):null;delete picks[h]}
    sec.querySelectorAll('tr.picked').forEach(function(t){t.classList.remove('picked')});
    var lab=sec.querySelector('.picklabel'),go=sec.querySelector('button.go');
    if(row){row.classList.add('picked');if(picks[h]&&lab)lab.textContent=row.getAttribute('data-label')||'';if(go)go.disabled=false}
  })}
  function tick(){fetch(BASE+'/fragment'+Q+'t='+Date.now(),{cache:'no-store'}).then(function(r){return r.ok?r.text():null}).then(function(h){
    if(!h)return;var keep={};body.querySelectorAll('[data-status]').forEach(function(s){if(s.textContent)keep[s.getAttribute('data-status')]=s.textContent});
    body.innerHTML=h;Object.keys(keep).forEach(function(k){var s=body.querySelector('[data-status='+q(k)+']');if(s)s.textContent=keep[k]});applyPicks();
  }).catch(function(){})}
  setInterval(tick,every);applyPicks();
  function post(url,payload){return fetch(url,{method:'POST',mode:'cors',headers:{'content-type':'application/json'},body:JSON.stringify(payload)})}
  function withQuery(url,params){var u=url+(url.indexOf('?')<0?'?':'&')+Object.keys(params).map(function(k){return encodeURIComponent(k)+'='+encodeURIComponent(params[k])}).join('&');window.open(u,'_blank','noopener');return u}
  function stamp(){return new Date().toLocaleTimeString('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',second:'2-digit'})}
  var NOANSWER=${JSON.stringify(LAUNCH_NO_ANSWER)};
  document.getElementById('engine-save').onclick=function(){try{localStorage.setItem(KEY,engine());localStorage.setItem(MKEY,mode())}catch(e){}estat.textContent='saved: '+mode()};
  document.getElementById('engine-test').onclick=function(){var u=engine();if(!u){estat.textContent='set a URL first';return}
    if(mode()==='open'){withQuery(u,{atticus:'ping',at:new Date().toISOString()});estat.textContent='opened your page with atticus=ping';return}
    estat.textContent='sending…';post(u,{type:'atticus.kalshi_fair.ping',at:new Date().toISOString()}).then(function(r){estat.textContent='engine answered '+r.status}).catch(function(){estat.textContent=NOANSWER})};
  document.addEventListener('change',function(e){if(e.target&&e.target.name==='mode'){try{localStorage.setItem(MKEY,mode())}catch(x){}}});
  document.addEventListener('click',function(e){
    var b=e.target.closest?e.target.closest('button.go,button.use'):null;if(!b)return;
    var h=b.getAttribute('data-ladder'),one=b.getAttribute('data-ticker');
    if(b.classList.contains('use')){picks[h]=b.getAttribute('data-id');applyPicks();return}
    var id=one,st;
    if(one){st=body.querySelector('[data-status='+q('t:'+one)+']')}
    else{var sec=body.querySelector('section[data-ladder='+q(h)+']'),row=sec?sec.querySelector('tr.picked'):null;id=row?row.getAttribute('data-id'):(sec?sec.getAttribute('data-pick'):'');st=body.querySelector('[data-status='+q(h)+']')}
    var u=engine();
    if(!id){if(st)st.textContent='nothing to send';return}
    if(!u){if(st)st.textContent='set the engine URL below';document.querySelector('details').open=true;input.focus();return}
    b.disabled=true;if(st)st.textContent='fetching the contract…';
    fetch(BASE+'/api/row'+Q+'ticker='+encodeURIComponent(id),{cache:'no-store'}).then(function(r){if(!r.ok)throw new Error('contract '+r.status);return r.json()})
      .then(function(p){
        if(mode()==='open'){
          var src=location.origin+BASE+'/api/row?ticker='+encodeURIComponent(id);
          withQuery(u,{atticus:'kalshi_fair',ticker:id,event:p.event,settlesAt:p.settlesAt,market:p.market,src:src});
          if(st)st.textContent='opened your page · '+stamp();return null}
        if(st)st.textContent='posting…';return post(u,p).then(function(r){if(st)st.textContent='engine answered '+r.status+' · '+stamp()},function(){if(st)st.textContent=NOANSWER})})
      .catch(function(err){if(st)st.textContent='this page could not read the contract ('+(err&&err.message||err)+'). Reload the page.'})
      .then(function(){b.disabled=false});
  });
})();
</script></body></html>`;
}
