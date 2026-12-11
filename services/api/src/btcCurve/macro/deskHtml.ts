/**
 * The operator's view as three screens (desk.ts): Now, Record, Rules. One frame, one set of
 * tabs, each a plain address so a screen can be bookmarked, and nothing on any of them that
 * does not say how it was made.
 *
 * The page works without its script: every sort, filter and page of the list is an address.
 * The script only swaps the part that changed, so the reader keeps his place.
 */

import { pageLinksHtml, type PageLink } from "../pageLinks";
import { DESK_ROWS_EACH_SIDE, TAKEN_PAGE, newYorkStamp, readsAs, takenPage, takenQuery, type DeskLadder, type DeskNow, type DeskRules, type ReadsAs, type TakenAsk, type TakenPage, type TakenRow, type TakenSort } from "./desk";
import { FEW_LADDERS } from "./grade";
import {
  BAR_MAX_AGE_MS,
  REPLAY_CLIP,
  REPLAY_FROM_LEFT_MS,
  REPLAY_MIN_FAIR_CENTS,
  REPLAY_MIN_PAST_CENTS,
  REPLAY_TO_LEFT_MS,
  SETTLE_CHECK,
  TICK_MAX_AGE_MS,
  type IndexReplay,
  type ReplayView,
  type StoodLine,
  type TakeLine,
} from "./replay";
import { OFFSET_WORDS, bookWords, centsCell, fairTable, fairWords, hedgedWords, leanWords, leftOutList, priceAgeTable, priceSection, quotingSection, restingSection, streamSection, takeRow, takeTable, takeWords, triggerSection } from "./replayHtml";
import { STANDING_RULES } from "./rules";
import { STYLE } from "./weekly";

export const DESK_TITLE = "Operator view";
/** seconds between refreshes of the Now screen */
export const DESK_NOW_EVERY_SEC = 15;

/** where the view is mounted, the key its links carry, and the service's own line of links */
export interface DeskFrame {
  base: string;
  token?: string;
  links?: PageLink[];
}

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
const num = (v: number, digits = 0): string => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const signed = (v: number, digits = 2): string => `${v > 0 ? "+" : v < 0 ? "-" : ""}${num(Math.abs(v), digits)}`;
const dollars = (v: number): string => `${v < 0 ? "-" : ""}$${num(Math.abs(Math.round(v)))}`;
const centsOf = (v: number): string => `${num(v, Number.isInteger(v) ? 0 : 1)}¢`;
const NY_CLOCK = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const NY_CLOCK_SEC = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", second: "2-digit" });
const NY_DAY = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const clock = (iso: string): string => NY_CLOCK.format(new Date(iso));
const dayClock = (iso: string): string => NY_DAY.format(new Date(iso));
const age = (sec: number): string => (sec < 90 ? `${num(sec)} s` : sec < 5400 ? `${num(sec / 60)} min` : `${num(sec / 3600, 1)} h`);
const left = (sec: number): string => (sec < 120 ? `${num(sec)} s` : `${num(sec / 60)} min`);
/** A count of contracts: Kalshi fills parts of one, and a part is not shown as none. */
const size = (v: number): string => num(v, Number.isInteger(v) || v >= 100 ? 0 : 2);
const plural = (n: number, one: string, many = `${one}s`): string => `${num(n)} ${n === 1 ? one : many}`;

/** An address under the mount, with the key and whatever else is asked. */
const at = (f: DeskFrame, path: string, query = ""): string => {
  const q = [f.token ? `k=${encodeURIComponent(f.token)}` : "", query].filter(Boolean).join("&");
  return `${f.base}${path}${q ? `?${q}` : ""}`;
};

const DESK_STYLE = `main{max-width:1240px}
.dk-top{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap;border-bottom:1px solid var(--line);margin:0 0 16px}
.dk-top h1{margin:0 0 8px}.dk-tabs{display:flex;gap:2px}
.dk-tabs a{padding:7px 14px;font-size:13px;color:var(--dim);text-decoration:none;border-bottom:2px solid transparent;margin-bottom:-1px}
.dk-tabs a:hover{color:var(--ink)}.dk-tabs a.on{color:var(--ink);font-weight:600;border-bottom-color:var(--ink)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:0 0 6px}
.tile{border:1px solid var(--line);border-radius:8px;padding:10px 12px;display:flex;flex-direction:column;gap:2px;min-width:0}
.tile .k{font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:var(--dim)}.tile .v{font-size:17px;font-weight:600;letter-spacing:-.01em;font-variant-numeric:tabular-nums}
.tile .s{font-size:12px;color:var(--dim)}.v.ok{color:var(--ok)}.v.warn{color:var(--hot)}.v.off{color:var(--dim)}
.asof{font-size:12px;color:var(--dim);margin:0 0 14px}
.say{font-size:15px;line-height:1.45;margin:0 0 10px;max-width:860px}.say b{font-weight:600}
.note{border-left:3px solid #d97706;background:#fffbeb;padding:8px 12px;font-size:13px;margin:0 0 14px;max-width:860px;border-radius:0 6px 6px 0}.note b{font-weight:600}
.note.good{border-left-color:var(--ok);background:#ecfdf5}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 6px}.chip{font-size:12px;border:1px solid var(--line);border-radius:12px;padding:2px 10px;color:var(--dim)}.chip b{color:var(--ink);font-weight:600}
.tag{display:inline-block;font-size:11px;font-weight:600;border-radius:4px;padding:1px 7px;white-space:nowrap}
.tag.gain{background:#ecfdf5;color:var(--ok)}.tag.loss{background:#fef2f2;color:var(--hot)}.tag.unclear,.tag.few{background:#f3f4f6;color:var(--dim)}.tag.flag{background:#fffbeb;color:#92400e}
details.fold{border:1px solid var(--line);border-radius:8px;margin:0 0 8px}
details.fold>summary{cursor:pointer;padding:9px 12px;font-size:13px;font-weight:600;list-style:none;display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}
details.fold>summary::-webkit-details-marker{display:none}details.fold>summary::before{content:"+";color:var(--dim);font-weight:400;width:10px;flex:none}details.fold[open]>summary::before{content:"\\2212"}
details.fold>summary .g{font-weight:400;color:var(--dim);font-size:12px}details.fold>summary .r{margin-left:auto;font-weight:400;color:var(--dim);font-size:12px;font-variant-numeric:tabular-nums}
details.fold>.in{padding:2px 12px 6px;border-top:1px solid var(--line)}details.fold>.in>.lead:first-child{margin-top:10px}
.filters{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;margin:8px 0 10px}
.filters label{display:flex;flex-direction:column;gap:2px;font-size:11px;color:var(--dim);letter-spacing:.04em;text-transform:uppercase}
.filters select{font:inherit;font-size:13px;padding:4px 6px;border:1px solid var(--line);border-radius:6px;background:#fff;color:var(--ink);text-transform:none;letter-spacing:0}
.btn{display:inline-block;font:inherit;font-size:13px;padding:5px 12px;border:1px solid var(--line);border-radius:6px;background:#fff;color:var(--ink);text-decoration:none;cursor:pointer}.btn:hover{border-color:var(--ink)}
.btn.end{margin-left:auto}.js .nojs{display:none}
th a{color:inherit;text-decoration:none;border-bottom:1px dotted var(--dim)}th a:hover{color:var(--ink)}th.on a{color:var(--ink);font-weight:600;border-bottom-color:transparent}
.pager{display:flex;gap:10px;align-items:center;font-size:13px;color:var(--dim);margin:0 0 14px}.pager .btn[aria-disabled]{opacity:.4;pointer-events:none}
#taken.busy{opacity:.5}#taken table{font-size:12px}#taken th,#taken td{padding:5px 6px}td.l,th.l{text-align:left}
dl.kv{display:grid;grid-template-columns:minmax(180px,max-content) 1fr;gap:4px 18px;font-size:13px;margin:6px 0 14px;max-width:860px}dl.kv dt{color:var(--dim)}dl.kv dd{margin:0}
ol.steps{margin:6px 0 14px;padding-left:20px;font-size:13px;max-width:860px}ol.steps li{margin:0 0 5px}
code{font:12px ui-monospace,SFMono-Regular,Menlo,monospace;background:#f3f4f6;padding:1px 5px;border-radius:4px}`;

type Tab = "now" | "record" | "rules";
const TABS: Array<[Tab, string, string]> = [
  ["now", "Now", "/desk"],
  ["record", "Record", "/desk/record"],
  ["rules", "Rules", "/desk/rules"],
];

function frame(tab: Tab, f: DeskFrame, body: string, opts: { refreshSec?: number; script?: string } = {}): string {
  const name = TABS.find((t) => t[0] === tab)?.[1] ?? "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">${opts.refreshSec ? `<meta http-equiv="refresh" content="${opts.refreshSec}">` : ""}<title>${esc(`${DESK_TITLE}: ${name}`)}</title>
<style>
${STYLE}
${DESK_STYLE}
</style></head><body><main>
${pageLinksHtml(f.links, DESK_TITLE)}
<header class="dk-top"><h1>${esc(DESK_TITLE)} <small>S&amp;P 500 and Nasdaq 100 on Kalshi, the contracts that settle in 15 minutes or on the hour</small></h1>
<nav class="dk-tabs">${TABS.map(([id, label, path]) => `<a href="${esc(at(f, path))}"${id === tab ? ' class="on" aria-current="page"' : ""}>${label}</a>`).join("")}</nav></header>
${body}
</main>${opts.script ? `<script>${opts.script}</script>` : ""}</body></html>`;
}

/* ---- Now ---- */

const tile = (label: string, value: string, tone: "ok" | "warn" | "off" | "", sub: string): string => `<div class="tile"><span class="k">${esc(label)}</span><b class="v ${tone}">${esc(value)}</b><span class="s">${esc(sub)}</span></div>`;

function tiles(n: DeskNow): string {
  const s = n.session;
  const session = s.open ? tile("New York session", "Open", "ok", s.closesAt ? `closes ${clock(s.closesAt)}` : "") : tile("New York session", "Shut", "off", s.opensAt ? `opens ${dayClock(s.opensAt)}. Holidays are not known to this clock` : "");
  const r = n.reading;
  const reading = !r ? tile("Reading", "Warming up", "off", "the first reading is in progress") : r.current ? tile("Reading", `${age(r.ageSec)} ago`, "ok", `Kalshi's books and the index, read every ${num(r.everySec)} s`) : tile("Reading", "Stopped", "warn", `no new reading since ${clock(r.at)}: nothing here is current`);
  const st = n.stream;
  const stream = !st.on
    ? tile("Kalshi book stream", "Off", "warn", st.why ?? "no Kalshi key is set")
    : st.connected
      ? tile("Kalshi book stream", "Recording", "ok", `${plural(st.watching, "contract")} watched, ${plural(st.holes, "hole")}, ${num(st.writtenTodayMb, 1)} MB today${st.dayLimitReached ? ": the day's limit is reached, nothing more is written today" : ""}`)
      : st.lastError
        ? tile("Kalshi book stream", "Not connected", "warn", st.lastError)
        : tile("Kalshi book stream", "Standing by", "off", `connects when a contract is within ${num(st.aheadMin)} minutes of settling`);
  const prices = n.prices.map((p) => (p.price === null ? tile(`${p.market} price`, "Not read", "warn", "no price on this reading") : tile(`${p.market} price`, num(p.price, 2), "", `${p.ageSec === null ? "" : `${age(p.ageSec)} old. `}${p.what ? `Read from ${p.what}` : ""}`)));
  const ticks = n.ticks.files ? tile("Futures ticks", plural(n.ticks.files, "day file"), "ok", n.ticks.newestDay ? `newest ${n.ticks.newestDay}, used by the record` : "used by the record") : tile("Futures ticks", "None held", "warn", "fair prices run on a stand-in price until a firm's ticks arrive");
  return `<div class="tiles">${session}${reading}${stream}${prices.join("")}${ticks}</div>`;
}

const sideWords = (side: "buy" | "sell"): string => (side === "buy" ? "Buy at the offer" : "Sell at the bid");

function ladderFold(l: DeskLadder): string {
  const state = !l.graded ? `<span class="tag few">no fair price</span>` : l.outside ? `<span class="tag flag">${plural(l.outside, "price")} outside the band</span>` : `<span class="tag unclear">inside the band</span>`;
  const rows = l.rows
    .map((r) => {
      const o = r.outside;
      return `<tr><td>${esc(r.label)}</td><td>${r.bidCents === null ? '<span class="dim">none</span>' : centsOf(r.bidCents)}</td><td>${r.bidCents === null ? "" : num(r.bidQty)}</td><td>${r.askCents === null ? '<span class="dim">none</span>' : centsOf(r.askCents)}</td><td>${r.askCents === null ? "" : num(r.askQty)}</td><td>${r.fairCents === null ? '<span class="dim">none</span>' : centsOf(r.fairCents)}</td><td>${r.lowCents === null || r.highCents === null ? "" : `${num(r.lowCents, 1)} to ${num(r.highCents, 1)}`}</td><td class="l">${o ? `<span class="tag flag">${sideWords(o.side)}, ${num(o.pastBandCents, 1)}¢ past the band</span>` : ""}</td></tr>`;
    })
    .join("");
  return `<details class="fold" data-k="${esc(l.event)}"><summary>${esc(l.kind)} <span class="g">settles ${esc(clock(l.settlesAt))}, ${left(l.secondsLeft)} left</span>${state}<span class="r">${l.price === null ? "no price read" : `fair prices set against ${num(l.price, 2)}${l.priceAgeSec === null ? "" : `, ${age(l.priceAgeSec)} old at the reading`}`}${l.spreadCents === null ? "" : ` · spread ${num(l.spreadCents, 1)}¢`}</span></summary>
<div class="in">${l.why ? `<p class="lead">${esc(l.why)}</p>` : ""}<div class="tbl"><table><thead><tr><th>Contract</th><th>Bid</th><th>Contracts</th><th>Offer</th><th>Contracts</th><th>Fair price</th><th>Band</th><th class="l">After the fee</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="lead">The ${DESK_ROWS_EACH_SIDE} contracts either side of the money, and any other outside its band. <code>${esc(l.event)}</code>${l.swing === "minutes" ? " The swing is measured from the index's own one-minute moves." : l.swing === "options" ? " The swing is read from option quotes." : ""}</p></div></details>`;
}

/** The part of the Now screen that changes: served on its own for the refresh. */
export function renderDeskNowBody(n: DeskNow, f: DeskFrame): string {
  const head = `${tiles(n)}<p class="asof">As of ${esc(NY_CLOCK_SEC.format(new Date(n.at)))} New York. This screen refreshes every ${DESK_NOW_EVERY_SEC} seconds; the reading under it is renewed${n.reading ? ` every ${num(n.reading.everySec)} seconds` : " once a minute"}.</p>`;
  if (!n.reading) return `${head}<p class="say">The first reading is in progress. The contracts appear here when it lands.</p>`;
  const next = n.next ? ` Next to settle: ${esc(n.next.kind)}, ${esc(dayClock(n.next.settlesAt))} New York.` : "";
  if (!n.inPlay.length) {
    const why = n.session.open ? "No contract of these kinds settles within the hour." : `<b>The New York session is shut, so no contract is in its final hour.</b>${n.session.opensAt ? ` It opens ${esc(dayClock(n.session.opensAt))} New York.` : ""}`;
    return `${head}<p class="say">${why}${next}</p><p class="lead">What these contracts did on the days already settled is on <a href="${esc(at(f, "/desk/record"))}">Record</a>.</p>`;
  }
  const near = n.inPlay.reduce((s, l) => s + l.rows.length, 0);
  const graded = n.inPlay.filter((l) => l.graded).length;
  const outside = n.outside.length
    ? `<div class="tbl"><table><thead><tr><th>Contract</th><th class="l">Kind</th><th class="l">Settles</th><th class="l">What stands</th><th>Price</th><th>Contracts</th><th>Fair price</th><th>Band</th><th>Past the band, after the fee</th><th>Own book read</th></tr></thead><tbody>${n.outside
        .map(
          (o) =>
            `<tr><td>${esc(o.label)}</td><td class="l">${esc(o.kind)}</td><td class="l">${esc(clock(o.settlesAt))}, ${left(o.secondsLeft)} left</td><td class="l">${sideWords(o.side)}</td><td>${centsOf(o.priceCents)}</td><td>${num(o.qty)}</td><td>${centsOf(o.fairCents)}</td><td>${num(o.lowCents, 1)} to ${num(o.highCents, 1)}</td><td>${num(o.pastBandCents, 1)}¢</td><td>${o.confirmed ? "yes" : "no"}</td></tr>`,
        )
        .join("")}</tbody></table></div>`
    : `<p class="lead">None on this reading.</p>`;
  return `${head}<p class="say"><b>${plural(n.inPlay.length, "ladder")} in ${n.inPlay.length === 1 ? "its" : "their"} final hour</b>, ${graded === n.inPlay.length ? "all" : `${num(graded)} of them`} with fair prices, ${plural(near, "contract")} near the money, <b>${plural(n.outside.length, "Kalshi price")} outside the band after the fee</b>.</p>
<h2>Kalshi prices outside the band <small>on this reading</small></h2>
${outside}
<p class="lead"><b>A price flagged here is a lead to look at, not a result.</b> The reading is up to ${n.reading ? num(n.reading.everySec) : "60"} seconds old and the price under each fair price is read once a reading, so a Kalshi quote that has already moved can still show. What taking such prices made on settled days is on <a href="${esc(at(f, "/desk/record"))}">Record</a>.</p>
<h2>Ladders in their final hour <small>soonest first</small></h2>
${n.inPlay.map(ladderFold).join("")}`;
}

const NOW_SCRIPT = `(function(){var b=document.getElementById("now");if(!b||!window.fetch)return;setInterval(function(){fetch(b.getAttribute("data-frag"),{cache:"no-store"}).then(function(r){if(!r.ok)throw 0;return r.text()}).then(function(h){var o=[].map.call(b.querySelectorAll("details[open]"),function(d){return d.getAttribute("data-k")});b.innerHTML=h;[].forEach.call(b.querySelectorAll("details[data-k]"),function(d){if(o.indexOf(d.getAttribute("data-k"))>=0)d.open=true})}).catch(function(){})},${DESK_NOW_EVERY_SEC * 1000})})();`;

export function renderDeskNow(n: DeskNow, f: DeskFrame): string {
  return frame("now", f, `<div id="now" data-frag="${esc(at(f, "/desk/now"))}">${renderDeskNowBody(n, f)}</div>`, { script: NOW_SCRIPT });
}

/* ---- Record ---- */

const READS: Record<ReadsAs, [string, string]> = {
  gain: ["clear gain", "more than twice its error above nothing, with and without the offset"],
  loss: ["clear loss", "more than twice its error below nothing, with and without the offset"],
  unclear: ["not clear", "within twice its error of nothing, or the offset figure does not agree"],
  few: ["too few ladders", `under ${FEW_LADDERS} ladders: a count, not a result`],
};
const readsTag = (c: TakeLine): string => {
  const r = readsAs(c);
  return `<span class="tag ${r}" title="${esc(READS[r][1])}">${READS[r][0]}</span>`;
};

const stoodCell = (st: StoodLine | null | undefined, has: boolean): string => (!has ? '<td class="dim">needs the stream</td>' : st ? `<td title="${num(st.ended)} windows seen to end; nine in ten under ${num(st.p90Sec, 2)} s">${num(st.medianSec, 2)} s</td>` : '<td class="dim">none seen</td>');

function kindRow(label: string, c: TakeLine | null, stood: StoodLine | null | undefined, hasStream: boolean, strong = false): string {
  if (!c) return `<tr><td>${esc(label)}</td><td colspan="7" class="dim">none</td></tr>`;
  return `<tr${strong ? ' class="all"' : ""}><td>${esc(label)}</td><td>${num(c.taken)}</td><td>${c.days ? num(c.taken / c.days) : ""}</td>${stoodCell(stood, hasStream)}${centsCell(c, c.ladders)}${centsCell(c.hedged, c.ladders)}<td>${dollars(c.dollarsAtClip)}${c.dollarsSe === null ? "" : ` <span class="dim">± ${num(c.dollarsSe)}</span>`}</td><td>${readsTag(c)}</td></tr>`;
}

const fold = (title: string, gist: string, body: string): string => `<details class="fold"><summary>${esc(title)} <span class="g">${esc(gist)}</span></summary><div class="in">${body}</div></details>`;
/** A section of the replay page without its own heading: the fold's title says it. */
const headless = (html: string): string => html.replace(/^\s*<h2>[\s\S]*?<\/h2>/, "");
const each = (c: TakeLine | null): string => (c ? `${signed(c.centsEach)}¢${c.hedged ? `, ${signed(c.hedged.centsEach)}¢ with the offset` : ""}` : "none");

const SORT_HEAD: Array<[TakenSort | null, string, boolean]> = [
  ["at", "New York time", true],
  [null, "Contract", true],
  [null, "Kind", true],
  [null, "Side", true],
  ["priceCents", "Price", false],
  [null, "Fair price, band", false],
  ["contracts", "Contracts", false],
  ["secondsLeft", "Left", false],
  [null, "Settled yes", false],
  ["cents", "Cents after fee", false],
  ["hedgedCents", "With the offset", false],
];
const STREAM_HEAD: Array<[TakenSort | null, string, boolean]> = [
  ["seconds", "Outside the band", false],
  [null, "Opened by", true],
  [null, "Traded there", false],
];

function takenRow(r: TakenRow, stream: boolean): string {
  return `<tr><td>${esc(newYorkStamp(r.at))}</td><td class="l">${esc(r.ticker)}</td><td class="l">${esc(r.kind)}</td><td class="l">${r.side === "buy" ? "bought" : "sold"}</td><td>${num(r.priceCents, 1)}¢</td><td>${num(r.fairCents, 1)}¢, ${num(r.lowCents, 1)} to ${num(r.highCents, 1)}</td><td>${size(r.contracts)}</td><td>${num(r.secondsLeft / 60, 1)} min</td><td>${r.paid ? "yes" : "no"}</td><td class="${r.cents > 0 ? "up" : "down"}">${signed(r.cents)}</td><td>${r.hedgedCents === null ? "" : signed(r.hedgedCents)}</td>${stream ? `<td>${r.cutShort ? "at least " : ""}${r.seconds === null ? "" : `${num(r.seconds, 2)} s`}</td><td class="l">${r.openedBy === "price" ? "the index" : "the quote"}</td><td>${r.traded === null ? "" : size(r.traded)}</td>` : ""}</tr>`;
}

/** The list of prices taken with its filters, its sort and its pages: served on its own when any of them changes. */
export function renderTaken(p: TakenPage, f: DeskFrame): string {
  const a = p.ask;
  const stream = a.source === "stream";
  const link = (over: Partial<TakenAsk>): { href: string; q: string } => {
    const q = takenQuery(a, over);
    return { href: `${at(f, "/desk/record", q)}#taken`, q };
  };
  const th = ([key, label, leftAligned]: [TakenSort | null, string, boolean]): string => {
    if (!key) return `<th${leftAligned ? ' class="l"' : ""}>${label}</th>`;
    const on = a.sort === key;
    const to = link({ sort: key, dir: on && a.dir === "desc" ? "asc" : "desc", offset: 0 });
    return `<th class="${on ? "on" : ""}${leftAligned ? " l" : ""}"${on ? ` aria-sort="${a.dir === "asc" ? "ascending" : "descending"}"` : ""}><a href="${esc(to.href)}" data-q="${esc(to.q)}" title="Sort by this column">${label}${on ? (a.dir === "asc" ? " ▲" : " ▼") : ""}</a></th>`;
  };
  const option = (value: string, label: string, chosen: boolean): string => `<option value="${esc(value)}"${chosen ? " selected" : ""}>${esc(label)}</option>`;
  const select = (name: string, label: string, options: string[]): string => `<label>${label}<select name="${name}">${options.join("")}</select></label>`;
  const csv = at(f, "/api/desk/trades.csv", takenQuery(a, { offset: 0, limit: TAKEN_PAGE }));
  const prev = link({ offset: Math.max(0, a.offset - a.limit) });
  const next = link({ offset: a.offset + a.limit });
  const last = Math.min(p.matched, a.offset + p.rows.length);
  const filtered = Boolean(a.kind || a.side || a.day);
  const what = stream ? "windows on the stream" : "trades on the tape";
  return `<form class="filters" method="get" action="${esc(`${f.base}/desk/record`)}#taken">${f.token ? `<input type="hidden" name="k" value="${esc(f.token)}">` : ""}<input type="hidden" name="sort" value="${a.sort}"><input type="hidden" name="dir" value="${a.dir}">
${p.hasStream ? select("source", "Record", [option("tape", "Kalshi's trade tape", !stream), option("stream", "Kalshi's book stream", stream)]) : ""}
${select("day", "Day", [option("", "Every day", !a.day), ...p.days.map((d) => option(d, d, a.day === d))])}
${select("kind", "Kind of contract", [option("", "Every kind", !a.kind), ...p.kinds.map((k) => option(k, k, a.kind === k))])}
${select("side", "Side", [option("", "Bought and sold", !a.side), option("buy", "Bought", a.side === "buy"), option("sell", "Sold", a.side === "sell")])}
<button class="btn nojs" type="submit">Apply</button>
<a class="btn end" href="${esc(csv)}" download>Download ${num(p.matched)} rows (CSV)</a></form>
<p class="lead">${filtered ? `<b>${num(p.matched)} of ${num(p.held)}</b> ${what} match.` : `<b>${num(p.matched)}</b> ${what}.`}${p.heldIsAll ? "" : ` The list holds the newest ${num(p.held)} of ${num(p.taken)} taken.`}${p.meanCents === null ? "" : ` Plain mean of these rows: ${signed(p.meanCents)}¢ a contract after the fee${p.meanHedgedCents === null ? "" : `, ${signed(p.meanHedgedCents)}¢ with the offset`}.${filtered ? " <b>A slice picked after the fact is a count, not a result.</b>" : ""}`}</p>
${
  p.rows.length
    ? `<div class="tbl"><table><thead><tr>${[...SORT_HEAD, ...(stream ? STREAM_HEAD : [])].map(th).join("")}</tr></thead><tbody>${p.rows.map((r) => takenRow(r, stream)).join("")}</tbody></table></div>
<div class="pager"><span>${num(a.offset + 1)} to ${num(last)} of ${num(p.matched)}</span><a class="btn" href="${esc(prev.href)}" data-q="${esc(prev.q)}" data-top${a.offset > 0 ? "" : ' aria-disabled="true" tabindex="-1"'}>Previous page</a><a class="btn" href="${esc(next.href)}" data-q="${esc(next.q)}" data-top${last < p.matched ? "" : ' aria-disabled="true" tabindex="-1"'}>Next page</a></div>`
    : `<p class="lead">No row matches.</p>`
}`;
}

const TAKEN_SCRIPT = `(function(){var b=document.getElementById("taken");if(!b||!window.fetch||!window.URLSearchParams)return;document.documentElement.className+=" js";
function join(u,q){return q?u+(u.indexOf("?")<0?"?":"&")+q:u}
function load(q,top){b.className="busy";fetch(join(b.getAttribute("data-frag"),q),{cache:"no-store"}).then(function(r){if(!r.ok)throw 0;return r.text()}).then(function(h){b.innerHTML=h;b.className="";var t=document.getElementById("taken-head");if(top&&t&&t.scrollIntoView)t.scrollIntoView();try{history.replaceState(null,"",join(b.getAttribute("data-page"),q)+"#taken")}catch(e){}}).catch(function(){location.href=join(b.getAttribute("data-page"),q)+"#taken"})}
function asked(f){var p=new URLSearchParams(),e=f.elements;for(var i=0;i<e.length;i++){var x=e[i];if(!x.name||x.name==="k"||!x.value)continue;if((x.name==="sort"&&x.value==="at")||(x.name==="dir"&&x.value==="desc")||(x.name==="source"&&x.value==="tape"))continue;p.set(x.name,x.value)}return p.toString()}
b.addEventListener("click",function(e){var a=e.target.closest?e.target.closest("a[data-q]"):null;if(!a||a.getAttribute("aria-disabled"))return;e.preventDefault();load(a.getAttribute("data-q"),a.hasAttribute("data-top"))});
b.addEventListener("change",function(e){if(e.target.form)load(asked(e.target.form))});
b.addEventListener("submit",function(e){e.preventDefault();load(asked(e.target))})})();`;

function recordBody(r: IndexReplay, view: Extract<ReplayView, { state: "ready" }>, ask: TakenAsk, f: DeskFrame): string {
  const t = r.tape;
  const s = r.stream;
  const all = t.taken.all;
  const priced = t.priceFrom.ticks + t.priceFrom.minuteBar;
  const onTicks = t.priceFrom.ticks > t.priceFrom.minuteBar;
  const span = r.days.length > 1 ? `${r.days[0]} to ${r.days[r.days.length - 1]}` : (r.days[0] ?? "");
  const standIn = onTicks
    ? `<p class="note good"><b>Priced off futures ticks.</b> The fair price was worked off a firm's futures tick on ${num(t.priceFrom.ticks)} of ${num(priced)} trades, and off the last one-minute index bar on the rest.</p>`
    : `<p class="note"><b>Stand-in price: read this as a check of the method, not as what a fast engine makes.</b> ${t.priceFrom.ticks ? `A futures tick was under the fair price on ${num(t.priceFrom.ticks)} of ${num(priced)} trades only.` : "No futures tick file is held."} The fair price is worked off the close of the last one-minute index bar, so the price under it is up to a minute old, and a Kalshi price that had already moved with the index can read as outside the band when it was not.</p>`;
  const up = t.taken.byDay.filter((d) => d.centsEach > 0).length;
  const stoodOf = (name: string): StoodLine | null | undefined => s?.stoodByKind.find((k) => k.name === name)?.stood;
  const restedFast = s?.resting.find((x) => x.delayMs === 0);
  const book = s?.quoting.find((x) => x.delayMs === 100 && x.improve) ?? s?.quoting[0];
  const needsStream = `<p class="lead">Orders of our own can only be replayed against Kalshi's book stream, which has recorded none of these days yet.</p>`;
  const folds = [
    fold("By day", t.taken.byDay.length ? `${plural(t.taken.byDay.length, "day")}: ${num(up)} above nothing, ${num(t.taken.byDay.length - up)} below` : "none", `${takeTable("Day the contract settled", "Taken", t.taken.byDay.map((d) => takeRow(d.day, d)))}<p class="lead">One day is a handful of ladders that share one market move: a single day's line is a count, not a result.</p>`),
    fold("By time left to settle", t.taken.byTimeLeft.map((c) => `${c.timeLeft}: ${signed(c.centsEach)}¢`).join(", ") || "none", takeTable("Time left when taken", "Taken", t.taken.byTimeLeft.map((c) => takeRow(`${c.timeLeft} left`, c)))),
    fold(
      "Bought and sold",
      `bought ${each(t.taken.buy)}; sold ${each(t.taken.sell)}`,
      `${takeTable("Side", "Taken", [takeRow("Bought: an offer under the band", t.taken.buy), takeRow("Sold: a bid over the band", t.taken.sell)])}${leanWords(t) ? `<p class="lead">${leanWords(t)}</p>` : ""}<p class="lead">${OFFSET_WORDS}</p>`,
    ),
    fold("Is the fair price more accurate than Kalshi's", fairWords(t.fair.all, onTicks).split(". ")[0].replace(/\.?$/, "."), fairTable(t)),
    fold("What an older price costs", "the same accuracy by how old the price under the fair price was", priceAgeTable(t)),
    ...(t.ladders.leftOut.length ? [fold("Ladders left out", plural(t.ladders.leftOut.length, "ladder"), leftOutList(t.ladders.leftOut))] : []),
    fold("The price under the fair price", r.ticks.length ? `${plural(r.ticks.length, "tick file")} held` : "waiting on the futures tick file", headless(priceSection(r))),
    fold("Kalshi's order book by stream", s ? `${plural(s.windows, "window")} outside the band on ${plural(s.ladders.seen, "ladder")}` : "not recorded on these days", headless(streamSection(s, r.streamOff))),
    fold("Orders left resting", !s ? "needs the stream" : restedFast?.filled ? `${plural(restedFast.filled, "order")} filled when moved at once: ${each(restedFast.all)}` : "nothing filled", s ? headless(restingSection(r)) : needsStream),
    fold("Quoting both sides as one book", !s ? "needs the stream" : book?.filled ? bookWords(book.book) : "nothing filled", s ? headless(quotingSection(r)) : needsStream),
    fold("The trade trigger", r.streamOnTrades ? "the record run on the future's quotes, and again on its trades" : "waiting on a tick file with the future's quotes and trades", headless(triggerSection(r))),
  ];
  const page = takenPage(r, ask);
  return `<p class="chips"><span class="chip"><b>Paper</b>: no order was placed</span><span class="chip"><b>${esc(span)}</b>, ${plural(r.days.length, "New York weekday")}, ${num(all?.days ?? 0)} with prices taken</span><span class="chip"><b>${num(t.ladders.used)}</b> ladders, <b>${num(t.trades)}</b> trades read</span><span class="chip">Price under the fair price: <b>${onTicks ? "futures ticks" : "minute bar, a stand-in"}</b></span><span class="chip">Book stream: <b>${s ? `${plural(s.ladders.seen, "ladder")} recorded` : "none recorded"}</b></span><span class="chip">Read ${age(view.ageSec)} ago${view.refreshing ? ", a newer one is being read" : ""}</span></p>
<p class="say"><b>${esc(takeWords(all))}</b> ${esc(hedgedWords(all))}</p>
${standIn}
<h2>One line for each kind of contract <small>Kalshi's trade tape, the final hour, after the taker fee</small></h2>
<div class="tbl"><table><thead><tr><th>Kind of contract</th><th>Prices taken</th><th>A day</th><th>Stood outside the band, middle</th><th>Cents a contract</th><th>With the futures offset</th><th>Dollars at ${REPLAY_CLIP} a price, all days</th><th>Reads as</th></tr></thead><tbody>
${kindRow("All", all, s?.stood, s !== null, true)}
${t.taken.byKind.map((c) => kindRow(c.name, c, stoodOf(c.name), s !== null)).join("")}
</tbody></table></div>
<p class="lead">A price is taken when a trade on Kalshi's tape went through under the band (bought) or over it (sold) after the fee: had we been first, that price was ours. Each is held to the settlement. The error after ± is the wider of two, over ladders and over days. <b>Reads as</b> says gain or loss only when the figure is more than twice that error from nothing on ${FEW_LADDERS} ladders or more, and the figure with the futures offset agrees. ${s ? "" : "How long a price stood can only be read off Kalshi's book stream, which has recorded none of these days yet. "}Dollars are a sum over prices that stood at different moments, not money that could all have been taken.</p>
<h2>The detail <small>open what you need</small></h2>
${folds.join("")}
<h2 id="taken-head">Every price taken <small>sort by a column, filter, download</small></h2>
<p class="lead">One row for each price taken. Left is the time to the settlement when it was taken. Settled yes says whether the contract paid its dollar: good for a contract bought, bad for one sold. Cents after fee is what the row made a contract, held to the settlement.</p>
<div id="taken" data-frag="${esc(at(f, "/desk/taken"))}" data-page="${esc(at(f, "/desk/record"))}">${renderTaken(page, f)}</div>
<h2>What these figures are not</h2>
<ul>${r.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`;
}

export function renderDeskRecord(view: ReplayView, ask: TakenAsk, f: DeskFrame): string {
  if (view.state === "reading") return frame("record", f, `<p class="say"><b>The record is being read.</b> Kalshi's trades and the index's one-minute bars for the last trading days are read once and then kept. The first read takes a few minutes. This screen refreshes itself.</p><p class="lead">${esc(view.progress)}</p>`, { refreshSec: 15 });
  if (view.state === "failed") return frame("record", f, `<p class="say"><b>The record could not be built.</b> ${esc(view.error)}. This screen tries again when it refreshes.</p>`, { refreshSec: 60 });
  return frame("record", f, recordBody(view.replay, view, ask, f), { script: TAKEN_SCRIPT });
}

/* ---- Rules ---- */

const minutes = (ms: number): string => num(ms / 60_000);
const share = (v: number): string => `${num(v * 100, v > 0 && v < 1 ? 1 : 0)}%`;

export function renderDeskRules(d: DeskRules, f: DeskFrame): string {
  const set = d.settings;
  const settled = d.settlement
    ? d.settlement.lines.length
      ? `<div class="tbl"><table><thead><tr><th>Kind of contract</th><th>Ladders settled</th><th>Settled on that close, to the cent</th><th>Within half an index point</th><th>Off by, the middle ladder</th><th>Off by, the furthest</th></tr></thead><tbody>${d.settlement.lines.map((l) => `<tr><td>${esc(l.name)}</td><td>${num(l.ladders)}</td><td>${share(l.exact)}</td><td>${share(l.withinHalfPoint)}</td><td>${num(l.medianOffPoints, 2)} points</td><td>${num(l.worstOffPoints, 2)} points</td></tr>`).join("")}</tbody></table></div>
<p class="lead">Measured on ${esc(d.settlement.days.length > 1 ? `${d.settlement.days[0]} to ${d.settlement.days[d.settlement.days.length - 1]}` : (d.settlement.days[0] ?? ""))}: Kalshi's settlement value against the close of the index's one-minute bar that ends at the settlement. The bar is the public one this service reads; where the two differ, this does not say which is right. A ladder settled more than ${num(SETTLE_CHECK * 100, 2)}% from that close is left out of the record and named there.</p>`
      : `<p class="lead">No settled ladder with a settlement value was read on the days replayed.</p>`
    : `<p class="lead">Measured when the record is read. <a href="${esc(at(f, "/desk/record"))}">Open Record</a> once, then come back.</p>`;
  const body = `<p class="say">What this view watches, what counts as a price taken, and how a result is judged. Every number here is the one the code runs on.</p>
<h2>What is watched</h2>
<div class="tbl"><table><thead><tr><th>Kind of contract</th><th class="l">Kalshi series</th><th class="l">Settles on</th></tr></thead><tbody>${d.watched.map((w) => `<tr><td>${esc(w.kind)}</td><td class="l"><code>${esc(w.series)}</code></td><td class="l" style="white-space:normal">${esc(w.settlesOn)}</td></tr>`).join("")}</tbody></table></div>
<p class="lead">In play from ${minutes(REPLAY_FROM_LEFT_MS)} minutes before a contract settles. The New York session is taken as 9:30 AM to 4 PM on weekdays; market holidays are not known to this clock.</p>
<h2>How Kalshi settled them <small>measured</small></h2>
${settled}
<h2>When a price is taken <small>on Record</small></h2>
<ol class="steps">
<li>The contract is in its final hour: from ${minutes(REPLAY_FROM_LEFT_MS)} minutes to ${minutes(REPLAY_TO_LEFT_MS)} minute before it settles.</li>
<li>Its fair price is between ${REPLAY_MIN_FAIR_CENTS} and ${100 - REPLAY_MIN_FAIR_CENTS} cents. Nearer either end the curve prices thinner than it should.</li>
<li>Bought: Kalshi's price plus the taker fee is under the low end of the band by more than ${REPLAY_MIN_PAST_CENTS} cents. Sold: Kalshi's price less the fee is over the high end by more than ${REPLAY_MIN_PAST_CENTS} cents.</li>
<li>Each price is taken once, where it stood, and held to the settlement. Dollars are counted at ${REPLAY_CLIP} contracts a price at the most.</li>
</ol>
<h2>Which price is under a fair price <small>on Record</small></h2>
<ol class="steps">
<li>A firm's futures tick no more than ${num(TICK_MAX_AGE_MS / 1000)} seconds old, brought to the index by the gap measured at the close of each one-minute index bar.</li>
<li>Failing that, on the book stream: the index as it was read while the stream recorded, no more than ${num(TICK_MAX_AGE_MS / 1000)} seconds old.</li>
<li>Failing that, the close of the last one-minute index bar, no more than ${num(BAR_MAX_AGE_MS / 1000)} seconds old. This is the stand-in, and every table says how often it was used.</li>
<li>With none of the three there is no fair price and nothing is taken.</li>
</ol>
<p class="lead">On Now the price is the one read with each reading (${num(set.readingEverySec)} seconds apart), and a Kalshi price is flagged when it is more than ${num(set.minPastBandCents, 1)} cents past the band after the fee.</p>
<h2>The futures offset</h2>
<p class="lead">${OFFSET_WORDS}</p>
<h2>How a result is judged</h2>
<ol class="steps">
<li>Each error is worked out twice, over ladders and over days. The wider of the two is shown and judged on.</li>
<li>A figure within twice its error of nothing cannot be told from nothing.</li>
<li>Under ${FEW_LADDERS} ladders a line is a count, not a result.</li>
<li>A slice picked after the fact (one day, one side) is a count, not a result.</li>
<li>Everything on Record is paper: no order was placed. Until the price under the fair price is a futures tick, it checks the method and does not forecast what a fast engine makes.</li>
</ol>
<h2>Stop numbers <small>when resting orders are pulled</small></h2>
<div class="tbl"><table><thead><tr><th>Kind of contract</th><th class="l">As set</th><th>State</th></tr></thead><tbody>${d.watched.map((w) => `<tr><td>${esc(w.kind)}</td><td class="l" style="white-space:normal">${w.stops.given ? w.stops.lines.map(esc).join("<br>") : '<span class="dim">None given yet.</span>'}</td><td>${w.stops.set ? '<span class="tag gain">set</span>' : `<span class="tag few">${w.stops.given ? "not all set" : "blank"}</span>`}</td></tr>`).join("")}</tbody></table></div>
<p class="lead">These are the trading firm's numbers, given through the <code>MACRO_KILL_RULES</code> setting. A blank is left blank, never guessed. The printable sheet for each kind of contract is on <a href="${esc(at(f, "/rules"))}">Rule sheets</a>.</p>
<h2>Settings in force</h2>
<dl class="kv">
<dt>Reading</dt><dd>every ${num(set.readingEverySec)} seconds</dd>
<dt>Flag on Now</dt><dd>more than ${num(set.minPastBandCents, 1)} cents past the band after the fee</dd>
<dt>Record</dt><dd>the last ${plural(set.replayDays, "New York trading day")}, built when first opened and kept an hour</dd>
<dt>Kalshi book stream</dt><dd>${set.stream.on ? `on: ${num(set.stream.rowsEachSide)} contracts either side of the money on each ladder, from ${num(set.stream.aheadMin)} minutes before it settles; the index read beside it every ${num(set.stream.priceEverySec)} seconds; files kept ${plural(set.stream.retainDays, "day")}, ${num(set.stream.maxMbADay)} MB a day at the most` : `off: ${esc(set.stream.why ?? "no Kalshi key is set")}`}</dd>
<dt>Sheet handed to an engine</dt><dd>${esc(set.sheet)}</dd>
</dl>
${fold("What stops a fair price being one, for an engine on the feed", `${STANDING_RULES.length} standing rules`, `<ol class="steps" style="margin-top:10px">${STANDING_RULES.map((r) => `<li>${esc(r)}</li>`).join("")}</ol>`)}`;
  return frame("rules", f, body);
}
