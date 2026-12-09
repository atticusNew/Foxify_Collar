/**
 * The reading as a page: a compact trading page in the shape of the BTC pairs page. A strip
 * with the reading's state, the Kalshi prices outside their fair band, then each market's
 * ladders as compact tables: Kalshi's book, the fair price and its band, where a resting quote
 * would still sit outside that band, a clean score, and one Launch per ladder that hands the
 * picked contract to the reader's engine (or opens his page with it). Server-rendered; the
 * body re-fetches itself every reading. No framework, no external assets.
 *
 * What a reader sees first is what can be acted on. Each market folds to one line that says
 * what it holds; a market with a price outside its band starts open, or the one with the best
 * score when there is none. Within a market the ladders are in order of how tradable they
 * are, the best one open and any other with something to send; the rest are one line each and
 * open on a click. What is open stays open through the refresh until the reader shuts it.
 * With the markets shut the page says so once, at the top, and not under every ladder.
 *
 * What it says and does not say. It shows Kalshi prices, a fair price built from option
 * quotes, and where a Kalshi price sits outside the fair band after Kalshi's fee. It does not
 * call anything an opportunity, and with no option quotes connected it shows no fair price
 * and grades nothing. The clean score ranks how tradable a contract is and how well its fair
 * price is pinned; it is not the gap, and the page says so. No em dashes in copy.
 *
 * Two readers. The operator (this service's own key) is shown how each fair price is read:
 * which option quotes, the swing, the gap, the carry, every allowance. A reader under a
 * firm's name (`operator: false`) is shown results only: the same prices, bands, room and
 * scores, a short account of what each figure means, and nothing of what a fair price is
 * made from (feed.ts says why).
 *
 * The page uses the stylesheet variables and class names of the BTC curve and pairs pages, so
 * the shell of a brand (brand.ts) themes it the same way.
 */

import { pageLinksHtml, type PageLink } from "../pageLinks";
import { MIN_QTY, nextSession, nextTrading } from "./model";
import { CLEAN_BAND_CENTS, CLEAN_DEPTH, CLEAN_MIN_FAIR_CENTS, CLEAN_MIN_PICK, CLEAN_SPREAD_CENTS, ROOM_MIN_CENTS, nearRows, rowLevel, type AssetView, type LadderView, type MacroReport, type NotGradedFor, type RowView } from "./report";
import { partnerReason } from "./feed";
import { GAP_MAX_AGE_MS, GAP_MIN, GAP_WANT } from "./settlementGap";
import type { Standout, Tenor } from "./types";

const esc = (s: unknown): string => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] as string);
const num = (v: number, digits = 0): string => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const cents = (v: number, digits = 1): string => `${v.toFixed(digits)}¢`;
const px = (v: number): string => (Number.isInteger(v) ? v.toFixed(0) : v.toFixed(1));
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

const TENOR_WORD: Record<Tenor, string> = { fifteen: "15 minutes", hourly: "Hourly", daily: "Daily", weekly: "Weekly", monthly: "Monthly", yearly: "Year-end" };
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

/**
 * Why nothing at all is graded on a reading that has fair prices: "price" when every ladder's
 * price is too old (the markets are shut, or the price source has stopped), "mixed" when the
 * ladders have reasons of their own, null when something is graded.
 */
export function ungraded(d: MacroReport): "price" | "mixed" | null {
  const withFair = d.assets.flatMap((a) => a.ladders).filter((l) => l.swingFrom !== null);
  if (!withFair.length || withFair.some((l) => l.notGraded === null)) return null;
  return withFair.every((l) => l.notGradedFor === "price") ? "price" : "mixed";
}

/** The one notice a reading with nothing graded carries, in place of the same line under every ladder. */
function shutBanner(d: MacroReport, operator: boolean): string {
  const why = ungraded(d);
  if (!why) return "";
  if (why === "mixed") return `<div class="banner" data-part="shut"><b>Nothing is graded on this reading.</b> Each ladder says why in its heading. Grading starts again on the first reading that clears it.</div>`;
  const nowMs = Date.parse(d.at);
  const ages = d.assets.flatMap((a) => (a.referenceAgeSec === null ? [] : [a.referenceAgeSec]));
  const newest = ages.length ? Math.min(...ages) : 0;
  const trading = nextTrading(nowMs);
  const session = nextSession(nowMs);
  const limit = Math.round(d.maxPriceAgeSec / 60);
  const resume =
    trading > nowMs
      ? `Futures trade again <b>${et(trading, d.at)}</b>, and grading starts on the first reading with a fresh price after that.`
      : `Grading starts again on the first reading with a price under ${limit} minutes old.`;
  const fullest = session > nowMs ? ` The tightest bands are in New York hours, from <b>${et(session, d.at)}</b>${operator ? ", when the option quotes are live too" : ""}.` : "";
  return `<div class="banner" data-part="shut"><b>${trading > nowMs ? "The markets are shut, so nothing is graded right now." : "The prices read are too old, so nothing is graded right now."}</b> The prices these ladders are set against last printed ${span(newest)} ago, and a price older than ${limit} minutes is not graded against: a gap to a last print says nothing. Fair prices below are as of that print. ${resume}${fullest} Holidays are not known to this page.</div>`;
}

function outsideSection(d: MacroReport, operator: boolean): string {
  const head = `<div class="h"><h2>Outside the fair band after fees <span class="meta">an offer under the band or a bid over it, by at least ${cents(d.minPastBandCents)} after Kalshi's taker fee · largest dollars at the size on the book first</span></h2></div>`;
  if (!d.optionSource) {
    return `<section data-part="outside">${head}<div class="note"><b>No fair prices yet, so nothing is graded.</b> ${operator ? "A fair price here is built from option quotes at each level, and no source of option quotes is connected. " : ""}What shows below is real and live: every Kalshi ladder with its prices and sizes, the price each is set against, and how old that price is.</div></section>`;
  }
  const graded = d.assets.some((a) => a.ladders.some((l) => l.swingFrom !== null));
  if (!graded) return `<section data-part="outside">${head}<div class="note">No fair price could be built on this reading, so nothing is graded. Each market below says why.</div></section>`;
  // with nothing graded the notice at the top has said so
  if (ungraded(d)) return "";
  if (!d.standouts.length) {
    const both = d.assets.reduce((n, a) => n + a.ladders.reduce((m, l) => m + l.roomBoth, 0), 0);
    return `<section data-part="outside">${head}<div class="note"><b>Nothing stands outside its band after fees on this reading.</b>${both ? ` ${num(both)} contract${both === 1 ? " has" : "s have"} room to quote on both sides of the band: the Room to quote column in each ladder says where.` : ""}</div></section>`;
  }
  const shown = d.standouts.slice(0, 25);
  const more = d.standouts.length > shown.length ? `<p class="dim">${num(d.standouts.length - shown.length)} more are in the data.</p>` : "";
  return `<section data-part="outside">${head}<div class="tbl"><table><thead><tr><th>Contract</th><th>Kalshi</th><th>Fair price</th><th>Outside the band by<br><small>after the fee</small></th><th>Offset</th><th>Kalshi read</th><th class="act"></th></tr></thead><tbody>${shown.map((s) => standoutRow(d, s)).join("")}</tbody></table></div>${more}</section>`;
}

function episodesSection(d: MacroReport): string {
  if (!d.optionSource) return "";
  const e = d.episodes;
  // with nothing graded and nothing counted there is nothing to say yet
  if (ungraded(d) && e.count === 0 && !e.open) return "";
  const since = d.collectingSince ? ` Counted since ${et(d.collectingSince, d.at)}.` : "";
  const lead =
    e.count === 0
      ? `no price has stayed outside its band for two readings or more in the last 24 hours.${e.open ? ` ${num(e.open)} going on now.` : ""}${since}`
      : `<b>${num(e.count)}</b> run${e.count === 1 ? "" : "s"} of two readings or more ended in the last 24 hours. Half lasted ${span(e.medianSeconds ?? 0)} or less; the longest lasted ${span(e.longestSeconds ?? 0)}.${e.open ? ` ${num(e.open)} going on now.` : ""}${since}`;
  const rows = e.latest
    .map((x) => {
      const a = d.assets.find((y) => y.id === x.asset);
      return `<tr><td class="lbl"><b>${esc(x.label)}</b><small>${esc(a?.name ?? x.asset)} · ${esc(x.ticker)}</small></td><td>${x.side === "buy" ? "Offer under the band" : "Bid over the band"}</td><td>${et(x.startedAt, d.at)}</td><td>${span(x.seconds)}<small>${num(x.cycles)} readings</small></td><td>${cents(x.peakPastBandCents)}</td><td>${sizeWords(x.minQty)}</td></tr>`;
    })
    .join("");
  const table = rows ? `<div class="tbl"><table><thead><tr><th>Contract</th><th>What stood out</th><th>From</th><th>Lasted</th><th>Most it was outside by</th><th>Least size on the book</th></tr></thead><tbody>${rows}</tbody></table></div>` : "";
  return `<section data-part="runs"><p class="epi">How long they last: ${lead}</p>${table}</section>`;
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
    // green for a score worth sending, plain for one that passes, grey for one that does not: a low score is thin books, not a fault
    const cls = r.clean >= 70 ? "ok" : r.clean >= CLEAN_MIN_PICK ? "" : "dim";
    const band = r.fair ? (r.fair.hi - r.fair.lo) * 100 : 0;
    return `<td><b class="${cls} big">${r.clean}</b><small>spread ${cents(r.askCents - r.bidCents, r.askCents - r.bidCents < 10 && !Number.isInteger(r.askCents - r.bidCents) ? 1 : 0)} · ${sizeWords(Math.min(r.bidQty, r.askQty))} deep · band ${cents(band)} wide</small></td>`;
  }
  let why = "no fair price";
  if (r.fair) {
    const fairCents = r.fair.p * 100;
    if (l.notGraded !== null) why = "";
    else if (!(r.bidCents > 0 && r.askCents < 100)) why = "not two-sided";
    else if (r.bidQty < MIN_QTY || r.askQty < MIN_QTY) why = "no size on one side";
    else if (fairCents < CLEAN_MIN_FAIR_CENTS || fairCents > 100 - CLEAN_MIN_FAIR_CENTS) why = `fair price within ${CLEAN_MIN_FAIR_CENTS}¢ of the end`;
    else why = "not scored";
  }
  return `<td class="dim">–${why ? `<small>${why}</small>` : ""}</td>`;
}

/** A side of a row stands outside its band by at least what the page lists: the row is marked the same way the list at the top is made. */
const listed = (s: Standout | null, min: number): boolean => s !== null && s.pastBandCents >= min;

/**
 * Where a quote can rest: the highest bid still under the band and the lowest offer still over
 * it, each only when it would be the best price on its side, written to the tenth of a cent the
 * band is written to. A price already outside the band is said here too, in the same colour as
 * the list at the top.
 */
function roomCell(r: RowView, under: boolean, over: boolean): string {
  if (under || over) {
    const s = (under ? r.buy : r.sell) as Standout;
    return `<td class="hot">${under ? "Offer under the band" : "Bid over the band"}<small>by ${cents(s.pastBandCents)} after the fee · ${sizeWords(s.qty)} at that price</small></td>`;
  }
  const room = r.room;
  // not graded, or a fair price too near an end for a cent of room to mean anything
  if (!room) return `<td class="dim">–</td>`;
  const bid = room.bidUpToCents;
  const offer = room.offerFromCents;
  if (bid === null && offer === null) return `<td class="dim" title="Kalshi's best bid and offer are within ${cents(ROOM_MIN_CENTS, 0)} of the band or inside it: no room to rest a better price outside it">–</td>`;
  const hasBid = r.bidCents > 0 && r.bidQty >= MIN_QTY;
  const hasAsk = r.askCents < 100 && r.askQty >= MIN_QTY;
  const parts: string[] = [];
  const notes: string[] = [];
  if (bid !== null) {
    parts.push(`bid up to <b>${cents(bid)}</b>`);
    notes.push(hasBid ? `${cents(bid - r.bidCents)} over the best bid` : "no bid on the book");
  }
  if (offer !== null) {
    parts.push(`offer from <b>${cents(offer)}</b>`);
    notes.push(hasAsk ? `${cents(r.askCents - offer)} under the best offer` : "no offer on the book");
  }
  return `<td${bid !== null && offer !== null ? ' class="both"' : ""}>${parts.join(" · ").replace(/^b/, "B").replace(/^o/, "O")}<small>${notes.join(" · ")}</small></td>`;
}

function ladderRow(a: AssetView, l: LadderView, r: RowView, atm: boolean, withFair: boolean, best: boolean, min: number, operator: boolean): string {
  const under = listed(r.buy, min);
  const over = listed(r.sell, min);
  const lbl = `<td class="lbl"><b>${esc(r.label)}</b><small>${[atm ? "at the money" : "", best ? '<span class="ok">cleanest</span>' : ""].filter(Boolean).join(" · ")}</small></td>`;
  const tail = `<td>${num(r.volume24h)}<small>${num(r.openInterest)} open</small></td>`;
  const cls = [atm ? "atm" : "", best ? "best" : ""].filter(Boolean).join(" ");
  if (!withFair) return `<tr${cls ? ` class="${cls}"` : ""}>${lbl}${kalshiCell(r)}${tail}</tr>`;
  const f = r.fair;
  const attrs = `${cls ? ` class="${cls}"` : ""} data-id="${esc(r.ticker)}" data-label="${esc(r.label)}${under || over ? " · outside the band" : l.notGraded !== null ? " · not graded" : ""}"`;
  if (!f) return `<tr${attrs} data-nolaunch>${lbl}${kalshiCell(r)}<td colspan="4" class="dim">no fair price<small>${operator ? "past the option strikes that could be read" : "too far from the price to give one"}</small></td>${tail}<td class="act"></td></tr>`;
  const per1000 = (-1000 * f.deltaPerUnit) / a.offset.dollarsPerUnit;
  return `<tr${attrs}>${lbl}${kalshiCell(r)}<td><b>${cents(f.p * 100)}</b><small>band ${cents(f.lo * 100)} to ${cents(f.hi * 100)}</small></td>${roomCell(r, under, over)}${cleanCell(l, r)}<td>${esc(offsetWords(per1000, a.offset.short))}</td>${tail}<td class="act"><button type="button" class="use" data-id="${esc(r.ticker)}" data-ladder="${esc(l.event)}" title="make this the contract the Launch button sends">pick</button></td></tr>`;
}

/** Why a ladder has nothing for Launch to send by default. */
function noPickReason(l: LadderView): string {
  if (l.swingFrom === null) return "no fair price on this ladder";
  if (l.notGraded !== null) return "not graded now: pick a row to send it as it stands";
  if (l.rows.some((r) => r.clean !== null)) return `no contract scores ${CLEAN_MIN_PICK} or more: pick a row to send it`;
  return "no contract two-sided with size";
}

/** A distance from the price read as "25.60 under (0.69%)". */
function gapWords(diff: number, price: number, decimals: number): string {
  if (Math.abs(diff) < 0.5 * 10 ** -decimals) return "level with";
  return `${num(Math.abs(diff), decimals)} ${diff < 0 ? "under" : "over"} (${((Math.abs(diff) / price) * 100).toFixed(2)}%)`;
}

const NOT_GRADED_SHORT: Record<NotGradedFor, string> = {
  settling: "within five minutes of settling",
  price: "the price read is too old",
  options: "the option quotes are too old",
  standIn: "the stand-in price is off Kalshi's own middle",
  level: "Kalshi's own prices have moved off the delayed price read",
};

/** The same for a reader who is shown results and not what they are made from. */
const NOT_GRADED_PARTNER: Record<NotGradedFor, string> = { ...NOT_GRADED_SHORT, options: "the inputs to the fair price are too old", standIn: "the price read is off Kalshi's own middle" };

/** How many of a ladder's rows stand outside the band by at least what the page lists. */
const outsideCount = (l: LadderView, min: number): number => l.rows.filter((r) => listed(r.buy, min) || listed(r.sell, min)).length;

/** What a ladder's heading says about it, open or shut: what there is to act on, or why there is nothing. */
function ladderSummary(d: MacroReport, l: LadderView, sharedReason: boolean, operator: boolean): string {
  const out = outsideCount(l, d.minPastBandCents);
  const books = l.spreadCents !== null ? `Kalshi's books about ${cents(l.spreadCents, Number.isInteger(l.spreadCents) ? 0 : 1)} wide near the money` : "no two-sided book near the money";
  if (l.swingFrom === null) return `<span class="dim">no fair price · ${books}</span>`;
  if (l.notGraded !== null) return `<span class="dim">${sharedReason ? "" : `not graded: ${(operator ? NOT_GRADED_SHORT : NOT_GRADED_PARTNER)[l.notGradedFor ?? "price"]} · `}${books}</span>`;
  const parts: string[] = [];
  if (out) parts.push(`<b class="hot">${num(out)} outside the band</b>`);
  if (l.score !== null) parts.push(`best score <b${l.score >= 70 ? ' class="ok"' : l.score >= CLEAN_MIN_PICK ? "" : ' class="dim"'}>${l.score}</b>`);
  if (l.roomBoth) parts.push(`room to quote both sides on ${num(l.roomBoth)}`);
  if (l.score === null || l.score < CLEAN_MIN_PICK) parts.push(`<span class="dim">${books}</span>`);
  return parts.join(" · ");
}

function ladderHtml(d: MacroReport, a: AssetView, l: LadderView, open: boolean, sharedReason: boolean, operator: boolean): string {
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
  // one line a reader needs, and the rest behind a click
  const lead: string[] = [];
  const more: string[] = [];
  if (l.forward !== null) {
    lead.push(`Expected at settlement <b>${num(l.forward, a.decimals)}</b>`);
    if (l.read) more.push(`the expected value is worked from ${esc(l.read.name)}${l.gap ? `, moved by the measured gap to Kalshi's index as it will stand at settlement: ${gapWords(l.forward - l.read.price, l.read.price, a.decimals)}` : ""}`);
  }
  if (l.kalshiMiddle !== null && (l.fairMiddle === null || l.notGradedFor === "level")) lead.push(`Kalshi's own prices put the middle at ${num(l.kalshiMiddle, a.decimals)}`);
  if (withFair && l.band !== null && l.forward !== null) {
    lead.push(`band ±${(l.band * 100).toFixed(2)}% of the price`);
    more.push(`the band is ±${num(l.band * l.forward, a.decimals)} on the price${l.swingBand !== null ? ` and ±${(l.swingBand * 100).toFixed(0)}% on the swing` : ""}`);
    if (l.swingKind === "minutes") more.push("the swing is measured from the index's own one-minute moves, today's and the last few sessions', for the time this contract has left; it is not from options");
    else more.push(`the swing is from the options settling ${et(l.swingFrom as string, d.at)}${l.optionsMorning ? ", which settle on that morning's opening prices and not at the close this contract names" : ""}${l.optionsAsOf ? `, quoted ${et(l.optionsAsOf, d.at)}` : ""}`);
  }
  more.push(`taker fee ${(l.feeTheta * 100).toFixed(1).replace(/\.0$/, "")}% × price × (1 − price)`);
  if (withFair && l.moneyCostCents !== null && l.moneyCostCents >= 0.05) more.push(`cost of money to settlement ${cents(l.moneyCostCents)} in the dollar, in the band`);
  more.push(esc(l.event));
  const fee = `taker fee ${(l.feeTheta * 100).toFixed(1).replace(/\.0$/, "")}% × price × (1 − price)`;
  // a reader shown results gets the value expected at settlement, Kalshi's own middle and the fee: not what the fair price is read from
  const facts = operator
    ? `<div class="facts">${lead.length ? `${lead.join(" · ")} · ` : ""}<details class="more" data-keep="f:${esc(l.event)}"><summary>how it is read</summary><span>${more.join(" · ").replace(/^t/, "T")}.</span></details></div>`
    : `<div class="facts">${[...lead.filter((x) => !x.startsWith("band ")), fee, esc(l.event)].join(" · ")}</div>`;
  const ownReason = withFair && l.notGraded && !sharedReason;
  const said = l.noFair || ownReason ? (operator ? (l.noFair ?? l.notGraded) : partnerReason(l, withFair)) : null;
  const why = said ? `<p class="warn">${esc(said)}</p>` : "";
  const head = withFair
    ? `<th>Level</th><th>Kalshi<br><small>Yes bid / offer · size</small></th><th>Fair price<br><small>and its band</small></th><th>Room to quote<br><small>outside the band, best on its side</small></th><th>Clean<br><small>0 to 100</small></th><th>Offset<br><small>per 1,000 bought</small></th><th>Traded, 24 h</th><th class="act"></th>`
    : `<th>Level</th><th>Kalshi<br><small>Yes bid / offer · size</small></th><th>Traded, 24 h</th>`;
  const hidden = l.rows.length - rows.length;
  const pick = l.pick ? l.rows.find((r) => r.ticker === l.pick) : undefined;
  const pickWords = pick ? `${pick.label}${listed(pick.buy, d.minPastBandCents) || listed(pick.sell, d.minPastBandCents) ? " · outside the band" : " · cleanest"}` : noPickReason(l);
  const launch = withFair
    ? `<div class="launch"><button type="button" class="go" data-ladder="${esc(l.event)}"${l.pick ? "" : " disabled"}>Launch</button><span class="picklabel">${esc(pickWords)}</span><small class="status" data-status="${esc(l.event)}"></small></div>`
    : "";
  const best = d.cleanest?.ticker ?? null;
  return `<section data-ladder="${esc(l.event)}" data-pick="${esc(l.pick ?? "")}"><details class="ladder" data-keep="l:${esc(l.event)}"${open ? " open" : ""}><summary><h3 title="${esc(l.rule)}">${esc(TENOR_WORD[l.tenor])} · settles ${et(l.settlesAt, d.at)}</h3><span class="meta">in ${span(l.secondsLeft)}</span><span class="sum">${ladderSummary(d, l, sharedReason, operator)}</span></summary>
<div class="lhead">${facts}${launch}</div>${why}
<div class="tbl${withFair ? "" : " narrow"}"><table><thead><tr>${head}</tr></thead><tbody>${rows.map((r) => ladderRow(a, l, r, r === atm, withFair, best !== null && r.ticker === best, d.minPastBandCents, operator)).join("")}</tbody></table></div>${hidden > 0 ? `<small>${num(hidden)} more levels further from the price are in the data.</small>` : ""}</details></section>`;
}

/**
 * A market's ladders in the order a reader wants them: one with a price outside its band
 * first, then by clean score, then by how wide Kalshi's books are near the money (the figure
 * each ladder's heading shows, which needs no fair price, so the order holds with the markets
 * shut), then the soonest. The order they came in is the order they settle in.
 */
export function rankLadders(ladders: LadderView[], min: number): LadderView[] {
  // in steps (a score by tens, a spread by doublings), so two ladders a point apart do not change places from one reading to the next
  const score = (v: number | null): number => (v === null ? -1 : Math.floor(v / 10));
  const tight = (v: number | null): number => (v === null ? -99 : -Math.floor(Math.log2(Math.max(1, v))));
  const key = (l: LadderView): number[] => [outsideCount(l, min) > 0 ? 1 : 0, score(l.score), tight(l.spreadCents)];
  return ladders
    .map((l, i) => ({ l, i, k: key(l) }))
    .sort((x, y) => y.k[0] - x.k[0] || y.k[1] - x.k[1] || y.k[2] - x.k[2] || x.i - y.i)
    .map((x) => x.l);
}

function optionsWords(d: MacroReport, a: AssetView, operator: boolean): string {
  const o = a.options;
  if (o.state === "read") return `<span>Option quotes <b>${et(o.asOf, d.at)}</b><small>${esc(a.optionsWhat)} · ${o.expiries} expir${o.expiries === 1 ? "y" : "ies"} read · swing at the money ${(o.atmIv * 100).toFixed(1)}% a year${operator && (o.quoteShare ?? 0) >= 0.005 ? `, known to ±${((o.quoteShare ?? 0) * 100).toFixed(0)}% from the width of the quotes` : ""}</small></span>`;
  if (o.state === "old") return `<span>Option quotes <b class="bad">too old</b><small>last made ${et(o.asOf, d.at)}, ${num(o.hours)} hours ago: no fair price is given</small></span>`;
  if (o.state === "failed") return `<span>Option quotes <b class="bad">not read</b><small>${esc(operator ? o.detail : "the source did not answer on this reading")}</small></span>`;
  return `<span>Option quotes <b>none connected</b><small>${esc(a.optionsWhat)} are what this market needs</small></span>`;
}

/** The ladders of a market that the page shows: the nearest few of each kind. The rest are in the data. */
function shownLadders(a: AssetView): LadderView[] {
  const seen = new Map<Tenor, number>();
  const shown: LadderView[] = [];
  for (const l of a.ladders) {
    const k = seen.get(l.tenor) ?? 0;
    seen.set(l.tenor, k + 1);
    if (k < SHOWN_PER_TENOR) shown.push(l);
  }
  return shown;
}

/** What a market has to act on, counted over the ladders the page shows. */
function marketCounts(a: AssetView, min: number): { ladders: number; outside: number; score: number | null; roomBoth: number } {
  const shown = shownLadders(a);
  const scores = shown.flatMap((l) => (l.score === null ? [] : [l.score]));
  return {
    ladders: shown.length,
    outside: shown.reduce((n, l) => n + outsideCount(l, min), 0),
    score: scores.length ? Math.max(...scores) : null,
    roomBoth: shown.reduce((n, l) => n + l.roomBoth, 0),
  };
}

/**
 * The markets that start open: every one with a price outside its band; with none anywhere,
 * the one with the best clean score; with nothing scored (the markets shut, or no option
 * quotes), the first that has a ladder. The markets keep the order they are listed in, so a
 * reader finds each where it was.
 */
export function openMarkets(d: MacroReport): Set<string> {
  const all = d.assets.map((a) => ({ id: a.id as string, ...marketCounts(a, d.minPastBandCents) }));
  const outside = all.filter((m) => m.outside > 0);
  if (outside.length) return new Set(outside.map((m) => m.id));
  let best: (typeof all)[number] | null = null;
  for (const m of all) if (m.score !== null && (!best || m.score > (best.score as number))) best = m;
  const first = best ?? all.find((m) => m.ladders > 0) ?? all[0];
  return new Set(first ? [first.id] : []);
}

const OPTIONS_SHORT: Record<AssetView["options"]["state"], string> = { read: "", old: "option quotes too old", failed: "option quotes not read", none: "no option quotes connected" };

/** What a market's line says about it, open or shut: what there is to act on, or why there is nothing. */
function marketSummary(d: MacroReport, a: AssetView, sharedReason: boolean, operator: boolean): string {
  const shown = shownLadders(a);
  if (!shown.length) return a.failed.length ? `<span class="bad">not answering on this reading</span>` : `<span class="dim">no open contract listed</span>`;
  const m = marketCounts(a, d.minPastBandCents);
  const count = `${num(m.ladders)} ladder${m.ladders === 1 ? "" : "s"}`;
  const fair = shown.filter((l) => l.swingFrom !== null);
  const why = !operator ? "" : a.reference?.noForward ? "the gap to Kalshi's index is not measured" : OPTIONS_SHORT[a.options.state];
  if (!fair.length) return `<span class="dim">no fair price${why ? `: ${why}` : operator ? "" : " on this reading"} · ${count}</span>`;
  if (!fair.some((l) => l.notGraded === null)) return `<span class="dim">${sharedReason ? "" : "not graded on this reading · "}${count}</span>`;
  const parts: string[] = [];
  if (m.outside) parts.push(`<b class="hot">${num(m.outside)} outside the band</b>`);
  if (m.score !== null) parts.push(`best score <b${m.score >= 70 ? ' class="ok"' : m.score >= CLEAN_MIN_PICK ? "" : ' class="dim"'}>${m.score}</b>`);
  if (m.roomBoth) parts.push(`room to quote both sides on ${num(m.roomBoth)}`);
  parts.push(`<span class="dim">${count}</span>`);
  return parts.join(" · ");
}

/** What a reader shown results is told of a market's fair prices: how fresh they are, and nothing of what they are made from. */
function inputsWords(d: MacroReport, a: AssetView): string {
  const o = a.options;
  if (a.reference?.noForward) return `<span>Fair prices <b class="bad">none on this reading</b><small>this market is not priced until its inputs are complete</small></span>`;
  if (o.state === "read") return `<span>Fair prices <b>as of ${et(o.asOf, d.at)}</b><small>the band widens with the age of what they are worked from</small></span>`;
  if (o.state === "old") return `<span>Fair prices <b class="bad">too old</b><small>last worked out ${et(o.asOf, d.at)}, ${num(o.hours)} hours ago: none is given</small></span>`;
  return `<span>Fair prices <b class="bad">none on this reading</b><small>they show again on the first reading that has them</small></span>`;
}

function assetSection(d: MacroReport, a: AssetView, operator: boolean, sharedReason: boolean, open: boolean): string {
  const ref = a.reference;
  const price = ref
    ? `<span>Price <b>${num(ref.read.price, a.decimals)}</b><small>${esc(ref.what)} · printed ${et(ref.read.atMs, d.at)}, ${span(a.referenceAgeSec ?? 0)} ago</small></span>`
    : `<span>Price <b class="bad">not read</b><small>the price source gave no trade price on this reading</small></span>`;
  const gap = ref?.gap
    ? `<span>Kalshi's index <b>${gapWords(ref.read.price * (ref.gap.ratio - 1), ref.read.price, a.decimals)}</b><small>against this future, measured · the middle of Kalshi's last ${ref.gap.samples} settlements, newest ${et(ref.gap.newestAt, d.at)} · none more than ${(ref.gap.spread * 100).toFixed(2)}% from it</small></span>`
    : ref?.noForward
      ? `<span>Kalshi's index <b class="bad">gap not measured</b><small>the index is not this future, so no fair price is given until it is</small></span>`
      : "";
  const carry = ref && ref.carryPerYear !== 0 && operator ? `<span>Carry <b>${(ref.carryPerYear * 100).toFixed(2)}%</b> a year<small>between the two nearest futures months</small></span>` : "";
  const offset = `<span>Offset <b>${esc(a.offset.short)}</b><small>${esc(a.offset.name)} · ${esc(a.offset.per)}</small></span>`;
  const shown = shownLadders(a);
  const hidden = a.ladders.length - shown.length;
  const failed = a.failed.length ? `<p class="bad">Not answering on this reading: ${a.failed.map((f) => esc(operator ? `${f.series} (${f.detail})` : f.series)).join(", ")}.</p>` : "";
  const none = !a.ladders.length && !a.failed.length ? `<p class="dim">Kalshi lists no open contract on this market right now.</p>` : "";
  const ranked = rankLadders(shown, d.minPastBandCents);
  // the best ladder is open, and so is any other with something to send; the rest are one line each
  const isOpen = (l: LadderView, i: number): boolean => i === 0 || l.pick !== null;
  const at = ref ? `<span class="meta">${num(ref.read.price, a.decimals)}</span>` : `<span class="meta bad">price not read</span>`;
  return `<details class="market" data-keep="m:${esc(a.id)}"${open ? " open" : ""}><summary><h2>${esc(a.name)}</h2>${at}<span class="sum">${marketSummary(d, a, sharedReason, operator)}</span></summary>
<p class="settles"${operator ? ` title="${esc(a.basisNote)}"` : ""}>Settles on: ${esc(a.settlesOn)}</p>
<div class="strip">${price}${operator ? `${gap}${carry}${optionsWords(d, a, operator)}` : inputsWords(d, a)}${offset}</div>${failed}${none}
${ranked.map((l, i) => ladderHtml(d, a, l, isOpen(l, i), sharedReason, operator)).join("\n")}
${hidden > 0 ? `<p class="dim">${num(hidden)} more ${esc(a.name)} ladder${hidden === 1 ? "" : "s"} settling later ${hidden === 1 ? "is" : "are"} in the data.</p>` : ""}</details>`;
}

/** The part of the page that changes every reading. */
export function renderMacroBody(d: MacroReport, opts: { operator?: boolean } = {}): string {
  const operator = opts.operator !== false;
  const ladders = d.assets.reduce((n, a) => n + a.ladders.length, 0);
  const rows = d.assets.reduce((n, a) => n + a.ladders.reduce((m, l) => m + l.rows.length, 0), 0);
  const rate = d.moneyRate ? `interest rate ${(d.moneyRate.perYear * 100).toFixed(1)}% a year, read off the ${esc(d.moneyRate.market)} options settling ${et(d.moneyRate.expiry, d.at)}` : "";
  const source = d.optionSource
    ? operator
      ? `<span>Option quotes <b>${esc(d.optionSource.label)}</b>${rate ? `<small>${rate}</small>` : ""}</span>`
      : ""
    : !operator
      ? `<span>Fair prices <b>none yet</b><small>they appear on the first reading that has them</small></span>`
      : `<span>Option quotes <b>none connected</b><small>${operator ? "set MACRO_OPTIONS_TRADIER_TOKEN, or MACRO_OPTIONS_FEED_URL for a desk's own feed" : "fair prices appear on the first reading after a source is connected"}</small></span>`;
  const shut = ungraded(d);
  const open = openMarkets(d);
  const best = d.cleanest;
  const bestAsset = best ? d.assets.find((a) => a.id === best.asset) : undefined;
  const cleanest = best
    ? `<span>Cleanest now <b>${esc(best.label)}</b><small>${esc(bestAsset?.name ?? best.asset)} · settles ${et(best.settlesAt, d.at)} · score ${best.score}</small></span>`
    : `<span>Cleanest now <b>–</b><small>${!d.optionSource ? "scored once fair prices show" : shut ? "nothing is graded on this reading" : d.assets.some((a) => a.ladders.some((l) => l.rows.some((r) => r.clean !== null))) ? `no contract scores ${CLEAN_MIN_PICK} or more` : "no contract two-sided with size and a fair price"}</small></span>`;
  const outside = !d.optionSource ? "" : shut ? `<span>Outside the band <b>–</b><small>nothing is graded on this reading</small></span>` : `<span>Outside the band <b${d.standouts.length ? ' class="hot"' : ""}>${num(d.standouts.length)}</b><small>after fees, by at least ${cents(d.minPastBandCents)}</small></span>`;
  const both = d.assets.reduce((n, a) => n + a.ladders.reduce((m, l) => m + l.roomBoth, 0), 0);
  const room = d.optionSource ? `<span>Room to quote <b>${shut ? "–" : num(both)}</b><small>${shut ? "counted once a reading is graded" : "contracts with room on both sides of the band"}</small></span>` : "";
  const failedPrices = d.pricesFailed.length ? `<p class="bad">Prices not read on this reading: ${d.pricesFailed.map((f) => esc(operator ? `${f.symbol} (${f.detail})` : f.symbol)).join(", ")}.</p>` : "";
  return `<div class="strip"><span>As of <b>${et(d.at, d.at)}</b><small>Kalshi: ${num(ladders)} ladders, ${num(rows)} open contracts read</small></span>${cleanest}${outside}${room}${source}<span class="right"><small>refresh ${d.intervalSec}s · stored ${d.collectingSince ? `since ${et(d.collectingSince, d.at)}` : "from this reading"}</small></span></div>
${failedPrices}
${shutBanner(d, operator)}
${outsideSection(d, operator)}
${episodesSection(d)}
<p class="order" data-part="order"><span>Markets and ladders fold to one line: click a line to open or shut it. What there is to act on starts open, the most tradable ladder first.</span><span class="all"><button type="button" class="lnk" data-all="open">open every market</button> · <button type="button" class="lnk" data-all="fold">fold every market</button></span></p>
${d.assets.map((a) => assetSection(d, a, operator, shut === "price", open.has(a.id))).join("\n")}`;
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
  /** where the same results are served to a platform, with the key in a header; named on the page of a reader shown results */
  feedBase?: string;
}

/**
 * The foot of the page for a reader who is shown results: the message, the feed, and what each
 * figure means. What a fair price is worked from, and with what allowances, is not on it.
 */
function partnerHow(d: MacroReport, base: string, feedBase: string | undefined, rulesHref: string, gradeHref: string): string {
  const feed = feedBase
    ? `<p><b>For a platform, not a browser.</b> <code>GET ${esc(feedBase)}/indexes</code> every ladder in short · <code>GET ${esc(feedBase)}/indexes/ladder?event=&lt;Kalshi event&gt;</code> one ladder with its price table · <code>GET ${esc(feedBase)}/indexes/contract?ticker=&lt;Kalshi ticker&gt;</code> one contract · <code>GET ${esc(feedBase)}/indexes/sheet</code> the cleanest contracts in one answer, each with its own short table and the offset at each entry (<code>contracts=</code> and <code>rows=</code> set how many). The key goes in a header (<code>Authorization: Bearer &lt;key&gt;</code> or <code>x-api-key</code>) and never in the address. A ladder's table gives each contract's fair price and band at a row of futures prices: read your own live futures price into it, in a straight line between two points, until <code>validUntil</code>, then ask again. <a href="${esc(rulesHref)}">Rule sheets to print</a>: one for each kind of contract, with your own stop numbers or a blank line for each. <a href="${esc(gradeHref)}">Weekly grade</a>: the last seven days against what Kalshi settled, by market, time to the close and size (<code>GET ${esc(feedBase)}/indexes/grade</code> for a platform).</p>`
    : "";
  return `<details id="how"><summary>The message Launch sends, the feed, and how to read this</summary>
<p>One Launch per ladder, and one beside every contract outside its band. A ladder's Launch sends its picked contract: the largest one outside its band when there is one, the cleanest contract when there is not and one scores ${CLEAN_MIN_PICK} or more, or the row whose <code>pick</code> you pressed. <b>send</b> does <code>POST</code> with JSON <code>{ type: "atticus.kalshi_fair", version: 2, at, market, ticker, event, label, settlesAt, kalshi, reference, fair, graded, notGraded, clean, room, outside, offset }</code>: <code>kalshi</code> the bid, offer, sizes, fee coefficient and whether the live order book was read; <code>reference</code> the price read, when it printed and the value expected at settlement; <code>fair</code> the fair price and the low and high of its band, in cents; <code>graded</code> false when the fair price is shown and not graded against, with <code>notGraded</code> saying why; <code>clean</code> the score; <code>room</code> the highest bid and the lowest offer that would rest outside the band and be the best price on their side, in cents (a side with no room is null); <code>outside</code> what stands outside the band after the fee, with the size and dollars; <code>offset</code> the futures contract and how many cancel the first move of 1,000 contracts bought. Test sends <code>{ type: "atticus.kalshi_fair.ping" }</code>. The endpoint must allow cross-origin POST from this page. <b>open</b> opens your URL in a new tab with <code>atticus=kalshi_fair&amp;ticker=&amp;event=&amp;settlesAt=&amp;market=&amp;src=&lt;this page's /api/row URL for it&gt;</code> (add this page's key to <code>src</code>); your page pulls the JSON from <code>src</code>.</p>
<p><code>GET ${esc(base)}/api/outside</code> every contract outside its band, as launch payloads · <code>GET ${esc(base)}/api/row?ticker=&lt;Kalshi ticker&gt;</code> one contract (add <code>k=</code> this page's key to each).</p>
${feed}
<ul class="limits">
<li><b>Fair price.</b> The chance the market finishes above a level, in cents on the dollar. For a bracket it is the chance of finishing between its two levels. It is Atticus's own figure.</li>
<li><b>Fair band.</b> Where the fair price could sit given what cannot be known exactly at the time of the reading. It is wider when the price read is older, when what the fair price is worked from is older, and close to settlement. A Kalshi price is only listed when it is outside the whole band after the fee.</li>
<li><b>Room to quote.</b> For someone who makes prices on Kalshi and offsets in futures. "Bid up to" is the highest bid that is still under the fair band and above Kalshi's best bid; "offer from" is the lowest offer still over the band and under Kalshi's best offer. A side is left out when Kalshi's best price is already within ${ROOM_MIN_CENTS}¢ of the band or inside it, and no room is given for a contract with a fair price under ${CLEAN_MIN_FAIR_CENTS}¢ or over ${100 - CLEAN_MIN_FAIR_CENTS}¢, where the fair price is least sure. It is where a quote can start, not a result: a resting order is filled when the market comes to it, which is when the fair price is moving too. No maker fee is counted.</li>
<li><b>Where no fair price is given.</b> Far from the price, where a fair price cannot be worked out well enough to stand behind.</li>
<li><b>What is not graded.</b> A price older than ${Math.round(d.maxPriceAgeSec / 60)} minutes is not graded against, and neither is a fair price whose inputs are too old. A contract within five minutes of settling is shown and not graded. A ladder that is not graded says why in its heading; when every ladder is waiting on a price, as with the markets shut, the page says so once at the top.</li>
<li><b>How long they last.</b> A run is one contract outside its band on the same side, reading after reading (one reading every ${d.intervalSec} seconds). It says how long a price stood, which is what decides whether an order can reach it.</li>
<li><b>Clean.</b> 35% how tight Kalshi's book is (a ${CLEAN_SPREAD_CENTS}¢ spread scores nothing), 30% the size at the thinner of its best bid and offer (${num(CLEAN_DEPTH)} contracts scores full), 35% how narrow the fair band is (${CLEAN_BAND_CENTS}¢ wide scores nothing). A contract scoring under ${CLEAN_MIN_PICK} is shown in grey and is not what Launch sends by default. It ranks how tradable a contract is. It is not the gap: the list at the top and the Room to quote column carry that.</li>
<li><b>Offset.</b> The futures position that cancels the first move of the market for 1,000 contracts. A yes-or-no contract's sensitivity changes fast near its level and near its time, so the offset has to be kept up; it is where a hedge starts, not a finished one.</li>
<li><b>Kalshi prices and sizes.</b> From Kalshi's public listing, which it serves up to 15 seconds old. The largest of the contracts outside their band are read again from the live order book before they are listed, and each says which read it is. A price with less than one contract behind it is shown dimmed, marked "no size", and is not counted as a price.</li>
<li><b>Market prices.</b> The futures prices on this page are delayed about ten minutes and the page reads once a minute. A platform with a live futures price should use the feed's price table, which is made for that.</li>
<li><b>Not counted.</b> The fee is Kalshi's taker fee. Fees and margin on the futures side, the cost of crossing the futures spread, and order-level fee rounding are not counted. Size is the size at the best price only.</li>
<li><b>What it is not.</b> Arithmetic over prices. Nothing here places an order or recommends one. The fair prices have not yet been graded against enough settlements to say how good they are.</li>
</ul>
<footer>Kalshi public market data · fair prices by Atticus</footer>
</details>`;
}

export function renderMacroHtml(d: MacroReport, opts: MacroPageOptions): string {
  const operator = opts.operator !== false;
  const base = (opts.base ?? "").replace(/\/$/, "");
  const q = opts.token ? `?k=${encodeURIComponent(opts.token)}&` : "?";
  const mode = opts.launchMode === "open" ? "open" : "send";
  const key = opts.token ? `?k=${encodeURIComponent(opts.token)}` : "";
  const api = operator
    ? `<p><code>GET ${esc(base)}/api/outside</code> every contract outside its band, as launch payloads · <code>GET ${esc(base)}/api/row?ticker=&lt;Kalshi ticker&gt;</code> one contract · <code>GET ${esc(base)}/api/report</code> every ladder · <code>GET ${esc(base)}/api/episodes</code> the runs kept${opts.token ? " (add <code>k=</code> the token to each)" : ""}.</p>`
    : `<p><code>GET ${esc(base)}/api/outside</code> every contract outside its band, as launch payloads · <code>GET ${esc(base)}/api/row?ticker=&lt;Kalshi ticker&gt;</code> one contract (add <code>k=</code> this page's key to each).</p>`;
  const sub = operator ? "Kalshi against futures and options" : "Kalshi against fair prices";
  const lead = operator
    ? "Its fair price here is worked out from option prices, with a band around it for what cannot be known exactly."
    : "Each has a fair price here, with a band around it for what cannot be known exactly.";
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${sub}</title>
<style>
:root{--ink:#111;--dim:#6b7280;--line:#e5e7eb;--k:#0a66c2;--p:#7c3aed;--m:#111;--hot:#b91c1c;--warm:#b45309;--ok:#047857;--best:#f0fdf4;--pick:#eff6ff}
*{box-sizing:border-box}body{margin:0;font:14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;color:var(--ink);background:#fff}
main{max-width:1240px;margin:0 auto;padding:14px 16px 40px}header{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap}h1{font-size:18px;margin:0;letter-spacing:-.01em}h1 small{display:inline;color:var(--dim);font-weight:400;font-size:13px;margin-left:8px}
.h{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap;margin:18px 0 4px}h2{font-size:16px;margin:0}h3{font-size:14px;margin:0}.meta{font-size:12px;font-weight:400;color:var(--dim);margin-left:8px}
.launch{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-left:auto}.launch .picklabel{font-size:13px;font-variant-numeric:tabular-nums}.launch small{display:inline}
.lead{margin:8px 0 0;font-size:13px;color:var(--dim);max-width:900px}.lead a{color:var(--k)}
.banner{border:1px solid var(--warm);border-left-width:4px;border-radius:8px;padding:10px 14px;margin:12px 0 4px;font-size:13px;line-height:1.5}.banner b{color:var(--ink)}
.order{display:flex;justify-content:space-between;gap:4px 16px;flex-wrap:wrap;font-size:12px;color:var(--dim);margin:26px 0 0}.order .all{white-space:nowrap}.lnk{background:none;border:0;padding:0;font:inherit;color:var(--k);cursor:pointer}.lnk:hover{text-decoration:underline}
details.market{margin:8px 0 0;font-size:inherit;color:inherit}details.market[open]{margin-bottom:26px}
details.market>summary{display:flex;align-items:baseline;gap:6px 12px;flex-wrap:wrap;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:#fafafa;color:var(--ink);font-size:inherit;cursor:pointer;list-style:none}details.market>summary::-webkit-details-marker{display:none}
details.market>summary::before{content:"\\25B8";color:var(--dim);width:10px;flex:none}details.market[open]>summary::before{content:"\\25BE"}
details.market>summary:hover{border-color:var(--k)}details.market>summary:hover::before,details.ladder>summary:hover::before{color:var(--k)}
details.market>summary .meta{margin-left:0;font-size:13px;color:var(--ink);font-variant-numeric:tabular-nums}details.market>summary .meta.bad{color:var(--hot)}
details.market>:not(summary){margin-left:12px;margin-right:12px}details.market>.strip{background:none;border:0;padding:0;margin-top:6px;margin-bottom:10px}.settles{font-size:12px;color:var(--dim);margin-top:8px;margin-bottom:0}.tbl.narrow{max-width:640px}
section[data-ladder]{margin-top:6px}details.ladder{margin:0;font-size:inherit;color:inherit;border-top:1px solid var(--line)}details.ladder[open]{margin-bottom:18px}
details.ladder>summary{display:flex;align-items:baseline;gap:6px 12px;flex-wrap:wrap;padding:9px 0 7px;color:var(--ink);font-size:inherit;cursor:pointer;list-style:none}details.ladder>summary::-webkit-details-marker{display:none}
details.ladder>summary::before{content:"\\25B8";color:var(--dim);width:10px;flex:none}details.ladder[open]>summary::before{content:"\\25BE"}
details.ladder>summary .meta{margin-left:0}.sum{font-size:12px;margin-left:auto;text-align:right;font-variant-numeric:tabular-nums}.sum b{font-size:13px}
.lhead{display:flex;align-items:center;gap:8px 16px;flex-wrap:wrap;margin:0 0 6px}
details.more{display:inline;margin:0;font-size:inherit;color:inherit}details.more>summary{display:inline;font-size:inherit}details.more>span{display:block;margin-top:3px;max-width:900px}
p{margin:6px 0}.dim{color:var(--dim)}small{color:var(--dim);font-size:11px;display:block}.warn{color:var(--warm);font-size:12px;margin:4px 0}.facts{font-size:12px;color:var(--dim)}.facts b{color:var(--ink)}
.strip{display:flex;flex-wrap:wrap;gap:8px 22px;align-items:flex-start;margin:10px 0 2px;padding:8px 12px;border:1px solid var(--line);border-radius:8px;background:#fafafa}.strip b{font-variant-numeric:tabular-nums;font-size:15px}.strip span{max-width:400px}.strip .right{margin-left:auto}.strip .right small{display:inline}
.tbl{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th{font-weight:600;text-align:left;color:var(--dim);font-size:11px;border-bottom:1px solid var(--line);padding:4px 8px;vertical-align:bottom;white-space:nowrap}
td{padding:6px 8px;border-bottom:1px solid var(--line);white-space:nowrap;vertical-align:top}td.lbl b{font-size:14px}td small{white-space:normal;max-width:230px}tr.atm td{background:#fafafa}tr.best td{background:var(--best)}tr.picked td.lbl{box-shadow:inset 3px 0 0 var(--k)}tr.picked td.lbl b{color:var(--k)}td.both b{color:var(--ok)}
.big{font-size:17px}.hot{color:var(--hot);font-weight:600}.warm{color:var(--warm)}.ok{color:var(--ok)}.bad{color:var(--hot)}
.epi{font-size:12px;margin:10px 0 0;font-variant-numeric:tabular-nums}.epi small{margin-top:1px}
.note{border-left:3px solid var(--line);padding:4px 12px;color:var(--dim);font-size:13px;margin:8px 0}.note b{color:var(--ink)}
td.act{text-align:right}.go{background:var(--k);color:#fff;border:0;border-radius:7px;padding:7px 16px;font:600 13px inherit;cursor:pointer}.go.sm{padding:5px 11px;font-size:12px}.go:hover{filter:brightness(1.08)}.go:disabled{opacity:.5;cursor:default}.use{background:#fff;color:var(--k);border:1px solid var(--line);border-radius:7px;padding:5px 9px;font:500 12px inherit;cursor:pointer}tr.picked .use{background:var(--k);color:#fff;border-color:var(--k)}
details{margin:22px 0 0;font-size:12px;color:var(--dim)}summary{cursor:pointer;color:var(--k)}details p{margin:6px 0}details code{background:#f3f4f6;padding:1px 5px;border-radius:4px;color:var(--ink)}
details.enginebox{margin:10px 0 0;border:1px solid var(--line);border-radius:8px;padding:7px 12px}details.enginebox>summary{color:var(--dim)}details.enginebox>summary b{color:var(--ink);font-weight:600}details.enginebox>summary i{font-style:normal;color:var(--k);margin-left:8px}
.engine{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0}.engine input[type=url]{flex:1;min-width:260px;font:13px inherit;padding:6px 8px;border:1px solid var(--line);border-radius:6px}.engine button{font:500 12px inherit;padding:6px 10px;border:1px solid var(--line);border-radius:6px;background:#fff;cursor:pointer}.engine label.mode{display:inline-flex;align-items:center;gap:4px;color:var(--ink)}
.limits{padding-left:18px;margin:6px 0}.limits li{margin:4px 0}.limits b{color:var(--ink)}footer{margin-top:18px;color:var(--dim);font-size:11px}
@media (max-width:760px){td.lbl,th:first-child{position:sticky;left:0;background:#fff;z-index:1}td.act,th.act{position:sticky;right:0;background:#fff;z-index:1;box-shadow:-6px 0 8px -6px rgba(0,0,0,.15)}tr.atm td.lbl,tr.atm td.act{background:#fafafa}tr.best td.lbl,tr.best td.act{background:var(--best)}td small{white-space:nowrap;max-width:none}td.lbl small{white-space:normal;max-width:90px}.h{align-items:flex-start}.sum{margin-left:16px;text-align:left;width:100%}.launch{margin-left:0}.tbl.narrow{max-width:none}details.market>:not(summary){margin-left:0;margin-right:0}}
@media (min-width:761px){details.market[open]>summary{position:sticky;top:0;z-index:3}}
</style></head><body><main>
${pageLinksHtml(opts.links, "Indexes, gold, oil")}<header><h1>Indexes, gold, oil <small>${sub} · S&amp;P 500, Nasdaq 100, gold, WTI oil · read-only</small></h1><span class="dim" style="font-size:12px">Launch hands the picked contract to your engine; nothing here places an order.</span></header>
<p class="lead">Each Kalshi contract is a yes or no on where a market will finish. ${lead} A Kalshi price outside the band after the fee is listed first; Room to quote says where a resting bid or offer would still sit outside it. <a href="#how" id="how-link">How to read this</a>${operator ? ` · <a href="${esc(`${base}/desk${key}`)}">Operator view</a> · <a href="${esc(`${base}/grade${key}`)}">Weekly grade</a> · <a href="${esc(`${base}/replay${key}`)}">Final hour replay</a>` : ""}</p>
<details class="enginebox" id="engine-box"><summary>Engine: <b id="engine-shown">not set</b><i id="engine-hint">set where Launch sends</i></summary>
<div class="engine"><label for="engine">Engine</label><input id="engine" type="url" placeholder="https://your-engine.example/kalshi-fair" value="${esc(opts.launchUrl ?? "")}"><label class="mode"><input type="radio" name="mode" value="send"${mode === "send" ? " checked" : ""}> send (POST JSON)</label><label class="mode"><input type="radio" name="mode" value="open"${mode === "open" ? " checked" : ""}> open (your page, contract in the URL)</label><button type="button" id="engine-save">Save</button><button type="button" id="engine-test">Test</button><span id="engine-status"></span></div>
<p>The address is kept in this browser only. Launch sends one contract to it: the Kalshi price and size, the fair price and its band, the room to quote, and the futures offset. The message format is under "How to read this" at the foot of the page.</p>
</details>
<div id="body">${renderMacroBody(d, { operator })}</div>`;
  const how = `<details id="how"><summary>The message Launch sends, the API, and how to read this</summary>
<p>One Launch per ladder, and one beside every contract outside its band. A ladder's Launch sends its picked contract: the largest one outside its band when there is one, the cleanest contract when there is not and one scores ${CLEAN_MIN_PICK} or more, or the row whose <code>pick</code> you pressed. <b>send</b> does <code>POST</code> with JSON <code>{ type: "atticus.kalshi_fair", version: 1, at, market, ticker, event, label, settlesAt, kalshi, reference, fair, graded, notGraded, clean, room, outside, offset }</code>: <code>kalshi</code> the bid, offer, sizes, fee coefficient and whether the live order book was read; <code>reference</code> the price read, when it printed and the value expected at settlement; <code>fair</code> the fair price and its band in cents, the swing used, the option expiry it came from and when those quotes were made; <code>graded</code> false when the fair price is shown and not graded against, with <code>notGraded</code> saying why; <code>clean</code> the score; <code>room</code> the highest bid and the lowest offer that would rest outside the band and be the best price on their side, in cents (a side with no room is null); <code>outside</code> what stands outside the band after the fee, with the size and dollars; <code>offset</code> the futures contract and how many cancel the first move of 1,000 contracts bought. Test sends <code>{ type: "atticus.kalshi_fair.ping" }</code>. The endpoint must allow cross-origin POST from this page. <b>open</b> opens your URL in a new tab with <code>atticus=kalshi_fair&amp;ticker=&amp;event=&amp;settlesAt=&amp;market=&amp;src=&lt;this page's /api/row URL for it&gt;</code> (add this page's key to <code>src</code> if it has one); your page pulls the JSON from <code>src</code>.</p>
${api}
<ul class="limits">
<li><b>Fair price.</b> The chance the market finishes above a level, read off option prices at that level (the slope of the call price against the strike), so the lean of the option market is in it. A bracket is the chance of finishing above its bottom less the chance of finishing above its top. One swing figure for a whole market is not used: it misprices the levels away from the money by several cents.</li>
<li><b>Reading the option quotes.</b> A fair price is a slope and a bracket is a change in slope, so noise in the quotes is magnified. Each strike counts by how tight its quote is. Near the money the put and the call at a strike are joined, so there is no step where one hands over to the other. The swings are smoothed over as few strikes as the quotes allow: a third of one standard move where quotes are tight, up to one and a half where they are wide, and a strike far off the curve its neighbours make is left out.</li>
<li><b>Fair band.</b> The price each ladder is set against printed some time ago. The fair price is worked out again with that price moved down and up by one standard move over its age, plus an allowance where the price read is not the settlement source itself. It is also worked out with the swing 3% lower and higher, plus 10% for each doubling between the life of the options read and the contract's own, plus 6% for each full trading day since the option quotes were made (by the square root of that time). Those allowances are set by judgment, not measured, and the stored record is there to check them. A Kalshi price is only listed when it is outside the whole band after the fee.</li>
<li><b>Room to quote.</b> For someone who makes prices on Kalshi and offsets in futures. "Bid up to" is the highest bid that is still under the fair band and above Kalshi's best bid; "offer from" is the lowest offer still over the band and under Kalshi's best offer. A side is left out when Kalshi's best price is already within ${ROOM_MIN_CENTS}¢ of the band or inside it, and no room is given for a contract with a fair price under ${CLEAN_MIN_FAIR_CENTS}¢ or over ${100 - CLEAN_MIN_FAIR_CENTS}¢, where the fair price is least sure. It is where a quote can start, not a result: a resting order is filled when the market comes to it, which is when the fair price is moving too, and this page reads once a minute. No maker fee is counted.</li>
<li><b>What is open and what is folded.</b> Each market is one line that opens and shuts on a click. The line carries its price, how many contracts stand outside their band, its best clean score and how many have room to quote on both sides. A market with a price outside its band starts open; when there is none anywhere, the market with the best score does. Within a market the ladders are in order: a price outside its band first, then by best clean score, then by how wide Kalshi's books are near the money, then the soonest. The first ladder is open, and so is any other with a contract to send. The rest are folded to one line that says why (wide books, or not graded). What is open stays open through the page's refresh until you shut it, and what you shut stays shut. A market folded with a price outside its band still says so on its line, and the list at the top carries every one.</li>
<li><b>Where no fair price is given.</b> Past the last option strike that could be read, and where the option quotes at the far ends do not make sense as chances: the chance of finishing above a level can only fall as the level rises, and strikes whose quotes say otherwise are cut off, not smoothed over.</li>
<li><b>What is not graded.</b> A price older than ${Math.round(d.maxPriceAgeSec / 60)} minutes is not graded against. In New York trading hours (9:30 AM to 4 PM on a weekday) option quotes older than ${Math.round(d.maxOptionAgeSec / 60)} minutes are not graded against either: the options are trading, so old quotes mean the source has stopped. Out of those hours the last session's quotes are all there is, and the band widens with their age instead. A contract within five minutes of settling is shown and not graded. A ladder that is not graded says why in its heading; when every ladder is waiting on a price, as with the markets shut, the page says so once at the top.</li>
<li><b>How long they last.</b> A run is one contract outside its band on the same side, reading after reading (one reading every ${d.intervalSec} seconds). It says how long a price stood, which is what decides whether an order can reach it.</li>
<li><b>The indexes out of hours.</b> Kalshi settles the S&amp;P 500 and Nasdaq 100 contracts on the index value. Outside New York hours the index does not print, so it is worked back from the futures price by the financing between two futures months.</li>
<li><b>Cost of money.</b> The band also carries the wait: a buyer pays now for a dollar at settlement, and a seller ties up the rest of the dollar until then. One interest rate is used for the whole reading, read off the longest-dated index options that were read (call minus put at each strike gives it): options with days to run cannot tell 3% from 6%. For a contract settling this week the cost is nothing. For one settling next year it is several cents, and it is why a year-out bracket bid well over its fair price can still be inside the band. Interest an account earns on its Kalshi balance is not counted.</li>
<li><b>Time.</b> Markets do not move evenly through the day, so time left is counted on a clock measured for each market: how much of a weekday's movement fell in each half hour of the New York day, from the market's own future over sixty days to 30 November 2026. An hour with the futures shut counts a tenth of an average overnight hour, which is a judgment. The clock is an average day: it does not know holidays, or whether figures are due this morning.</li>
<li><b>Hourly contracts.</b> There is no option expiry on the hour, so an hourly contract is set against the options for that day's close, down to five minutes before it settles. The band widens with the difference: 10% of the swing for each doubling, up to 75%. Near its time that makes a wide band, which is the honest answer: the fair price is a guide there, and only a large gap stands outside it.</li>
<li><b>Clean.</b> 35% how tight Kalshi's book is (a ${CLEAN_SPREAD_CENTS}¢ spread scores nothing), 30% the size at the thinner of its best bid and offer (${num(CLEAN_DEPTH)} contracts scores full), 35% how narrow the fair band is (${CLEAN_BAND_CENTS}¢ wide scores nothing). Scored only on a ladder graded on this reading, for a contract with at least one contract on both sides and a fair price between ${CLEAN_MIN_FAIR_CENTS}¢ and ${100 - CLEAN_MIN_FAIR_CENTS}¢. A contract scoring under ${CLEAN_MIN_PICK} is shown in grey, is not marked cleanest and is not what Launch sends by default; its <code>pick</code> button still sends it. It ranks how tradable a contract is and how well its fair price is pinned. It is not the gap: the list at the top and the Room to quote column carry that.</li>
<li><b>Offset.</b> The futures position that cancels the first move of the market for 1,000 contracts. A yes-or-no contract's sensitivity changes fast near its level and near its time, so the offset has to be kept up; it is where a hedge starts, not a finished one.</li>
<li><b>Kalshi prices and sizes.</b> From Kalshi's public listing, which it serves up to 15 seconds old. The largest of the contracts outside their band are read again from the live order book before they are listed, and each says which read it is. Kalshi sizes can be a fraction of a contract: a price with less than one contract behind it is shown dimmed, marked "no size", and is not counted as a price.</li>
<li><b>Market prices.</b> Yahoo Finance's public chart data: the indexes as they print in New York hours, futures delayed about ten minutes. A free source, good for a first look and not licensed to pass on. For the first minutes of a futures session it can give the last session's close as if it were a trade; a price outside its own session's range, or in the first 45 minutes of the session equal to the last close while it has traded at other prices, is not used, and the page says the price was not read. A desk's own feed replaces it and narrows every band.</li>
<li><b>Gold.</b> Kalshi settles on Pyth's 1-ounce gold index, which is not a futures price: over the week of 23 November 2026 it sat 0.7% to 0.8% under the active COMEX gold future (25 to 30 dollars), closing by about 0.02% a day. So the future is read and the gap is measured, from Kalshi's own published settlement values: each settled gold contract is set against the future's price at the minute it settled, and the gap used is the middle of the last ${GAP_WANT}. It is taken to close in a straight line by the start of the future's own month; half of what that rule moves the price by goes into the band, with how far the settlements sat from each other. With fewer than ${GAP_MIN} settlements in the last ${GAP_MAX_AGE_MS / 86_400_000} days to measure it from, gold gets no fair price. Each gold ladder is also checked against where Kalshi's own prices put the middle of the market, and is not graded when the two sit further apart than 0.1% of the price plus a tenth of one standard move. The swing is taken from options on the gold fund GLD, carried over by distance from the money. Those options carry their own lean, so a whole gold ladder can sit a cent or two to one side of Kalshi's prices without any one contract standing outside its band.</li>
<li><b>Oil.</b> Kalshi settles on the settlement price of ICE's WTI future for the month each contract names. The same month on NYMEX stands in for it. The swing is taken from options on the oil fund USO, which holds several months, so it can run under the front month's own swing.</li>
<li><b>Options that settle in the morning.</b> Where the only index options for a date settle on that morning's opening prices and not at the 4 PM close a contract names, the ladder says so. Over a year the difference is small against the band; it is said so the two are not taken for the same instant.</li>
<li><b>Not counted.</b> The fee is Kalshi's taker fee. Fees and margin on the futures side, the cost of crossing the futures spread, and order-level fee rounding are not counted. Size is the size at the best price only.</li>
<li><b>What it is not.</b> Arithmetic over public prices. Nothing here places an order or recommends one.</li>
</ul>
<footer>Kalshi public market data · market prices from Yahoo Finance's public chart data · ${d.optionSource ? `option quotes: ${esc(d.optionSource.label)}` : "no option quotes connected"}</footer>
</details>`;
  return `${head}
${operator ? how : partnerHow(d, base, opts.feedBase, `${base}/rules${opts.token ? `?k=${encodeURIComponent(opts.token)}` : ""}`, `${base}/grade${opts.token ? `?k=${encodeURIComponent(opts.token)}` : ""}`)}
</main>
<script>
(function(){
  var BASE=${JSON.stringify(base)},Q=${JSON.stringify(q)},every=${Math.max(20, opts.refreshSec)}*1000,body=document.getElementById('body');
  var KEY='atticus.indexes.engine',MKEY='atticus.indexes.mode',input=document.getElementById('engine'),estat=document.getElementById('engine-status');
  var picks={},kept={},box=document.getElementById('engine-box'),shown=document.getElementById('engine-shown'),hint=document.getElementById('engine-hint');
  var saved=null,savedMode=null;try{saved=localStorage.getItem(KEY);savedMode=localStorage.getItem(MKEY)}catch(e){}
  if(saved)input.value=saved;
  if(savedMode==='send'||savedMode==='open'){var r=document.querySelector('input[name=mode][value='+savedMode+']');if(r)r.checked=true}
  function engine(){return (input.value||'').trim()}
  function mode(){var m=document.querySelector('input[name=mode]:checked');return m&&m.value==='open'?'open':'send'}
  function showEngine(){var u=engine();shown.textContent=u?u:'not set';hint.textContent=u?(mode()==='open'?'opens your page':'sends to it')+' \u00b7 change':'set where Launch sends'}
  function applyKept(was){body.querySelectorAll('details[data-keep]').forEach(function(x){var k=x.getAttribute('data-keep');if(kept.hasOwnProperty(k))x.open=kept[k];else if(was&&was[k])x.open=true})}
  showEngine();
  function q(s){return '"'+String(s).replace(/"/g,'')+'"'}
  function applyPicks(){body.querySelectorAll('section[data-ladder]').forEach(function(sec){
    var h=sec.getAttribute('data-ladder'),id=picks[h],row=id?sec.querySelector('tr[data-id='+q(id)+']'):null;
    if(row&&row.hasAttribute('data-nolaunch'))row=null;
    if(!row){id=sec.getAttribute('data-pick')||'';row=id?sec.querySelector('tr[data-id='+q(id)+']'):null;delete picks[h]}
    sec.querySelectorAll('tr.picked').forEach(function(t){t.classList.remove('picked')});
    sec.querySelectorAll('button.use').forEach(function(u){u.textContent='pick'});
    var lab=sec.querySelector('.picklabel'),go=sec.querySelector('button.go');
    if(row){row.classList.add('picked');var u=row.querySelector('button.use');if(u)u.textContent='picked';if(picks[h]&&lab)lab.textContent=row.getAttribute('data-label')||'';if(go)go.disabled=false}
  })}
  function tick(){fetch(BASE+'/fragment'+Q+'t='+Date.now(),{cache:'no-store'}).then(function(r){if(r.status===410){location.reload();return null}return r.ok?r.text():null}).then(function(h){
    if(!h)return;var keep={},was={};body.querySelectorAll('[data-status]').forEach(function(s){if(s.textContent)keep[s.getAttribute('data-status')]=s.textContent});
    // nothing folds under the reader: what was open stays open, and only he shuts it
    body.querySelectorAll('details[data-keep]').forEach(function(x){if(x.open)was[x.getAttribute('data-keep')]=1});
    body.innerHTML=h;Object.keys(keep).forEach(function(k){var s=body.querySelector('[data-status='+q(k)+']');if(s)s.textContent=keep[k]});applyKept(was);applyPicks();
  }).catch(function(){})}
  setInterval(tick,every);applyPicks();
  function post(url,payload){return fetch(url,{method:'POST',mode:'cors',headers:{'content-type':'application/json'},body:JSON.stringify(payload)})}
  function withQuery(url,params){var u=url+(url.indexOf('?')<0?'?':'&')+Object.keys(params).map(function(k){return encodeURIComponent(k)+'='+encodeURIComponent(params[k])}).join('&');window.open(u,'_blank','noopener');return u}
  function stamp(){return new Date().toLocaleTimeString('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',second:'2-digit'})}
  var NOANSWER=${JSON.stringify(LAUNCH_NO_ANSWER)};
  document.getElementById('engine-save').onclick=function(){try{localStorage.setItem(KEY,engine());localStorage.setItem(MKEY,mode())}catch(e){}estat.textContent='saved: '+mode();showEngine()};
  input.addEventListener('input',showEngine);
  document.getElementById('how-link').onclick=function(){document.getElementById('how').open=true};
  document.getElementById('engine-test').onclick=function(){var u=engine();if(!u){estat.textContent='set a URL first';return}
    if(mode()==='open'){withQuery(u,{atticus:'ping',at:new Date().toISOString()});estat.textContent='opened your page with atticus=ping';return}
    estat.textContent='sending…';post(u,{type:'atticus.kalshi_fair.ping',at:new Date().toISOString()}).then(function(r){estat.textContent='engine answered '+r.status}).catch(function(){estat.textContent=NOANSWER})};
  document.addEventListener('change',function(e){if(e.target&&e.target.name==='mode'){try{localStorage.setItem(MKEY,mode())}catch(x){}showEngine()}});
  document.addEventListener('click',function(e){
    var sm=e.target.closest?e.target.closest('summary'):null,dt=sm?sm.parentNode:null;
    // what the reader opened or shut stays that way through the refresh
    if(dt&&dt.getAttribute&&dt.getAttribute('data-keep')){setTimeout(function(){kept[dt.getAttribute('data-keep')]=dt.open;
      // a market shut from its bar while scrolled down inside it: bring its line back into view
      if(!dt.open&&dt.classList.contains('market')&&dt.getBoundingClientRect().top<0)dt.scrollIntoView()},0);return}
    var all=e.target.closest?e.target.closest('[data-all]'):null;
    if(all){var on=all.getAttribute('data-all')==='open';body.querySelectorAll('details.market').forEach(function(x){x.open=on;kept[x.getAttribute('data-keep')]=on});return}
    var b=e.target.closest?e.target.closest('button.go,button.use'):null;if(!b)return;
    var h=b.getAttribute('data-ladder'),one=b.getAttribute('data-ticker');
    if(b.classList.contains('use')){picks[h]=b.getAttribute('data-id');applyPicks();return}
    var id=one,st;
    if(one){st=body.querySelector('[data-status='+q('t:'+one)+']')}
    else{var sec=body.querySelector('section[data-ladder='+q(h)+']'),row=sec?sec.querySelector('tr.picked'):null;id=row?row.getAttribute('data-id'):(sec?sec.getAttribute('data-pick'):'');st=body.querySelector('[data-status='+q(h)+']')}
    var u=engine();
    if(!id){if(st)st.textContent='nothing to send';return}
    if(!u){if(st)st.textContent='set the engine address at the top of the page';box.open=true;input.focus();return}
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
