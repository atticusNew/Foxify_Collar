/**
 * The replay as one page (replay.ts): what taking every price outside the band made in the
 * final hour, with and without the futures offset, the fair price against the price traded,
 * what an older price costs, Kalshi's own book near the money, and, where a stream was
 * recorded, how long those prices stood, what put them there, and what orders left resting at
 * the edges of the same band were filled on. For the operator.
 */

import { FEW_LADDERS } from "./grade";
import { NEAR_MONEY_CENTS, QUOTE_FEW_DAYS, REPLAY_CLIP, type BookLine, type FairLine, type IndexReplay, type LeftOut, type QuoteBookLine, type QuoteLine, type ReplayView, type RestLine, STILL_AFTER_MS, type StillLine, type StoodLine, type StreamReplay, type TakeLine, type TapeReplay, widerError } from "./replay";
import type { TickFile } from "./ticks";
import { shell } from "./weekly";

const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
const num = (v: number, digits = 0): string => v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const signed = (v: number, digits = 2): string => `${v > 0 ? "+" : v < 0 ? "-" : ""}${num(Math.abs(v), digits)}`;
const dollars = (v: number): string => `${v < 0 ? "-" : ""}$${num(Math.abs(Math.round(v)))}`;
const NY_TIME = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });
const when = (iso: string): string => NY_TIME.format(new Date(iso)).replace(/\s?[AP]M$/, "");
const few = (ladders: number): string => (ladders < FEW_LADDERS ? ' <small title="too few ladders to read anything into">count only</small>' : "");
const seconds = (v: number): string => (v >= 100 ? num(v) : v >= 10 ? num(v, 1) : num(v, 2));

/** The error to judge a result by: the wider of the one over ladders and the one over days. */
export const wider = widerError;

export const centsCell = (c: { centsEach: number; centsSe: number | null; centsSeByDay: number | null } | null, ladders: number): string => {
  if (!c) return '<td class="dim">not worked</td>';
  const se = wider(c);
  const clear = se !== null && ladders >= FEW_LADDERS && Math.abs(c.centsEach) > 2 * se;
  return `<td class="${clear ? (c.centsEach > 0 ? "up" : "down") : ""}">${signed(c.centsEach)}¢${se === null ? "" : ` <span class="dim" title="${c.centsSeByDay === null ? "over ladders" : `over ladders ${num(c.centsSe as number, 2)}, over days ${num(c.centsSeByDay, 2)}: the wider is shown`}">± ${num(se, 2)}</span>`}</td>`;
};

export function takeRow(label: string, c: TakeLine | null, strong = false): string {
  if (!c) return `<tr><td>${esc(label)}</td><td colspan="6" class="dim">none</td></tr>`;
  return `<tr${strong ? ' class="all"' : ""}><td>${esc(label)}${few(c.ladders)}</td><td>${num(c.taken)}</td><td>${num(c.ladders)}</td><td>${Math.round(c.won * 100)}%</td>${centsCell(c, c.ladders)}${centsCell(c.hedged, c.ladders)}<td>${dollars(c.dollarsAtClip)}${c.dollarsSe === null ? "" : ` <span class="dim">± ${num(c.dollarsSe)}</span>`}</td></tr>`;
}

export const takeTable = (head: string, first: string, rows: string[]): string =>
  `<div class="tbl"><table><thead><tr><th>${esc(head)}</th><th>${esc(first)}</th><th>Ladders</th><th>Made money</th><th>Cents a contract</th><th>With the futures offset</th><th>Dollars at ${REPLAY_CLIP} a price</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;

function fairRow(label: string, c: FairLine | null, strong = false): string {
  if (!c) return `<tr><td>${esc(label)}</td><td colspan="5" class="dim">none</td></tr>`;
  const d = c.difference;
  const clear = d.se !== null && c.ladders >= FEW_LADDERS && Math.abs(d.mean) > 2 * d.se;
  return `<tr${strong ? ' class="all"' : ""}><td>${esc(label)}${few(c.ladders)}</td><td>${num(c.trades)}</td><td>${num(c.ladders)}</td><td>${c.fairError.toFixed(4)}</td><td>${c.tradedError.toFixed(4)}</td><td class="${clear ? (d.mean < 0 ? "up" : "down") : ""}">${signed(d.mean, 4)}${d.se === null ? "" : ` <span class="dim">± ${d.se.toFixed(4)}</span>`}</td></tr>`;
}

/** What a line of takings says, in one plain sentence. */
export function takeWords(c: TakeLine | null): string {
  if (!c) return "No price stood outside the band after the fee.";
  const se = wider(c);
  const each = `${signed(c.centsEach)} cents a contract${se === null ? "" : `, give or take ${num(se, 2)}`}`;
  const said = `${num(c.taken)} price${c.taken === 1 ? "" : "s"} taken on ${num(c.ladders)} ladder${c.ladders === 1 ? "" : "s"} made ${each}.`;
  if (c.ladders < FEW_LADDERS || se === null) return `${said} Under ${FEW_LADDERS} ladders that is a count, not a result.`;
  if (Math.abs(c.centsEach) <= 2 * se) return `${said} That cannot be told from nothing.`;
  return `${said} That is clear of nothing on these days, ${c.centsEach > 0 ? "in favour of taking them" : "against taking them"}.`;
}

/** The same with the futures offset on, which takes part of the day's direction out. */
export function hedgedWords(c: TakeLine | null): string {
  const h = c?.hedged;
  if (!c || !h) return "";
  const se = wider(h);
  const said = `With the futures offset on they made ${signed(h.centsEach)} cents a contract${se === null ? "" : `, give or take ${num(se, 2)}`}.`;
  if (c.ladders < FEW_LADDERS || se === null) return said;
  if (Math.abs(h.centsEach) <= 2 * se) return `${said} That cannot be told from nothing.`;
  return `${said} That is clear of nothing on these days, ${h.centsEach > 0 ? "in favour of taking them" : "against taking them"}.`;
}

/** What the fair price against the price traded says, in one plain sentence. */
export function fairWords(c: FairLine | null, onTicks = false): string {
  if (!c) return "";
  const d = c.difference;
  if (c.ladders < FEW_LADDERS || d.se === null) return `Under ${FEW_LADDERS} ladders this is a count, not a result.`;
  if (Math.abs(d.mean) <= 2 * d.se) return "On these days the fair price and the price traded cannot be told apart.";
  if (d.mean > 0) return onTicks ? "On these days the price traded was closer to the settlement than the fair price." : "On these days the price traded was closer to the settlement than the fair price. With an index price up to a minute old under the fair price that is what to expect: the next table says what each minute of age costs.";
  return "On these days the fair price was closer to the settlement than the price traded.";
}

/** The left-out ladders, the first few by name. */
export const leftOutList = (xs: LeftOut[]): string => {
  if (!xs.length) return "";
  const shown = xs.slice(0, 8);
  return `<p class="lead"><b>Left out: ${num(xs.length)} ladder${xs.length === 1 ? "" : "s"}.</b> ${shown.map((x) => `${esc(x.event)}: ${esc(x.why)}${x.settledOn !== null && x.indexThen !== null ? ` (settled on ${num(x.settledOn, 2)}, the index stood at ${num(x.indexThen, 2)})` : ""}`).join("; ")}${xs.length > shown.length ? `; and ${num(xs.length - shown.length)} more, all in the call` : ""}.</p>`;
};

const MARKET_WORD: Record<string, string> = { sp500: "S&P 500", nasdaq100: "Nasdaq 100" };

const SOURCE_WORD: Record<TickFile["source"], string> = { future: "future", index: "index", etf: "fund" };

/** The price under the fair price: the tick files where they are held, the stand-ins said plainly where they are not. */
export function priceSection(r: IndexReplay): string {
  if (!r.ticks.length) return `<h2>The price under the fair price <small>stand-in</small></h2><p class="lead"><b>Waiting on the futures tick file.</b> ${esc(r.ticksOff ?? "")}</p>`;
  const row = (f: TickFile): string => `<tr><td>${esc(f.day)}</td><td>${esc(MARKET_WORD[f.market] ?? f.market)}</td><td>${SOURCE_WORD[f.source] ?? esc(f.source)}${f.symbol ? ` ${esc(f.symbol)}` : ""}</td><td>${num(f.quotes)}</td><td>${num(f.trades)}</td><td>${f.from && f.to ? `${esc(when(f.from))} to ${esc(when(f.to))}` : ""}</td></tr>`;
  const held = new Set(r.ticks.map((f) => f.day));
  const without = r.days.filter((d) => !held.has(d));
  return `<h2>The price under the fair price <small>${num(r.ticks.length)} tick file${r.ticks.length === 1 ? "" : "s"}</small></h2>
<p class="lead">On the days below the fair price is worked off ticks: ${r.tickSource ? `the ${SOURCE_WORD[r.tickSource]}'s alone, as asked` : "a future's where one is held, then the index's own (once a second), then the trades of the fund that tracks it"}. The index's own ticks are used as they are. A future's or a fund's are brought to the index by the gap between the two, measured against the index's own ticks where they are held for the day and at the close of every one-minute index bar where they are not. ${without.length ? `No tick file is held for ${esc(without.join(", "))}: on those days the stand-ins are used, and every table says how often.` : "Every day replayed has one."}</p>
<div class="tbl"><table><thead><tr><th>Day</th><th>Market</th><th>Price</th><th>Quotes kept</th><th>Trades</th><th>New York</th></tr></thead><tbody>${r.ticks.map(row).join("")}</tbody></table></div>`;
}

/** What the futures offset is and how it is put on. */
export const OFFSET_WORDS =
  "The offset is the future sold against a contract bought, or bought against one sold, in the size that cancels the contract's move for one index point when the price was taken. It is put on at the first price to come after the taking (the next futures tick, or the close of the minute under way where no tick is held), never at the price the taking was judged on, and held to the settlement. Half the future's spread is paid where it is known; no futures fee or margin is counted. It takes part of the day's direction out of each result, not all of it: an offset set once falls behind as the index moves. The error shown is the wider of two: over ladders, and over days.";

/** Which way the days replayed went, and what that does to buying and selling. Empty when it was not measured. */
export const leanWords = (t: TapeReplay): string =>
  t.lean
    ? `How these days leaned: over ${num(t.lean.trades)} trades in contracts that pay above a level, the mean price was ${num(t.lean.meanPriceCents, 1)} cents and ${num(t.lean.paidPct, 1)}% paid. When that share is well under the price the index fell into its settlements more often than it rose, which on its own makes selling look good and buying look bad. The column with the offset leans with it less.`
    : "";

/** The fair price against the price traded, on every trade: one sentence and the table under it. */
export function fairTable(t: TapeReplay): string {
  return `<p class="lead"><b>${esc(fairWords(t.fair.all, t.priceFrom.ticks > t.priceFrom.minuteBar))}</b> On every trade: squared error against the settlement, lower is better. A difference under 0 means the fair price was the closer of the two.</p>
<div class="tbl"><table><thead><tr><th></th><th>Trades</th><th>Ladders</th><th>Fair price</th><th>Price traded</th><th>Difference</th></tr></thead><tbody>
${fairRow("All", t.fair.all, true)}
${t.fair.byKind.map((c) => fairRow(c.name, c)).join("")}
${t.fair.byTimeLeft.map((c) => fairRow(`${c.timeLeft} left`, c)).join("")}
</tbody></table></div>`;
}

/** The same difference by how old the price under the fair price was. */
export function priceAgeTable(t: TapeReplay): string {
  const kinds = [...new Set(t.priceAge.flatMap((a) => a.byKind.map((c) => c.name)))];
  return `<p class="lead">The same difference by the index price under the fair price. It is the case for a live price: the older the index price, the further the fair price lands from the settlement, measured against the price traded.${t.priceFrom.ticks ? " The first row is the trades priced off a futures tick, which are not all the trades of the rows under it." : ""}</p>
<div class="tbl"><table><thead><tr><th>Index price</th>${kinds.map((k) => `<th>${esc(k)}</th>`).join("")}</tr></thead><tbody>
${t.priceAge.map((a) => `<tr><td>${a.price === "tick" ? "a futures tick" : a.olderBySec === 0 ? "a minute bar, up to a minute old" : `a minute bar, ${a.olderBySec / 60} to ${a.olderBySec / 60 + 1} minutes old`}</td>${kinds.map((k) => { const c = a.byKind.find((x) => x.name === k); return `<td>${c ? `${signed(c.difference.mean, 4)}${c.difference.se === null ? "" : ` <span class="dim">± ${c.difference.se.toFixed(4)}</span>`}` : ""}</td>`; }).join("")}</tr>`).join("")}
</tbody></table></div>`;
}

function tapeSection(t: TapeReplay): string {
  if (!t.trades) return `<h2>Kalshi's trade tape</h2><p class="lead">No trade was read in the final hour of a settled ladder on these days (${num(t.ladders.settled)} settled of ${num(t.ladders.asked)} looked for).</p>${leftOutList(t.ladders.leftOut)}`;
  const all = t.priceFrom.ticks + t.priceFrom.minuteBar;
  const source = t.priceFrom.ticks ? `The fair price was worked off a futures tick on ${num(t.priceFrom.ticks)} of ${num(all)} trades and off the last one-minute bar on the rest.` : "The index price under each fair price is the close of the last one-minute bar, so up to a minute old.";
  return `<h2>Kalshi's trade tape <small>${num(t.trades)} trades, ${num(t.contracts)} contracts, the final hour of ${num(t.ladders.used)} ladders</small></h2>
<p class="lead"><b>${esc(takeWords(t.taken.all))}</b> ${esc(hedgedWords(t.taken.all))} A trade is taken when the taker bought under the band or sold over it after the fee: had we been first, that price was ours. ${source}</p>
${takeTable("Prices outside the band", "Taken", [takeRow("All", t.taken.all, true), takeRow("Bought: an offer under the band", t.taken.buy), takeRow("Sold: a bid over the band", t.taken.sell), ...t.taken.byKind.map((c) => takeRow(c.name, c)), ...t.taken.byTimeLeft.map((c) => takeRow(`${c.timeLeft} left`, c))])}
<p class="lead">${OFFSET_WORDS}</p>
${leanWords(t) ? `<p class="lead">${leanWords(t)}</p>` : ""}
<h2>The fair price against the price traded</h2>
${fairTable(t)}
<h2>What an older price costs</h2>
${priceAgeTable(t)}
${leftOutList(t.ladders.leftOut)}
${
  t.list.length
    ? `<h2>The newest prices taken <small>${num(Math.min(40, t.list.length))} of ${num(t.taken.all?.taken ?? 0)}</small></h2>
<div class="tbl"><table><thead><tr><th>Contract</th><th>New York</th><th>Left</th><th>Side</th><th>Price</th><th>Fair, band</th><th>Contracts</th><th>Paid</th><th>Cents after fee</th><th>With the offset</th></tr></thead><tbody>
${t.list.slice(0, 40).map((x) => `<tr><td>${esc(x.ticker)}</td><td>${esc(when(x.at))}</td><td>${num(x.secondsLeft / 60, 1)} min</td><td>${x.side === "buy" ? "bought" : "sold"}</td><td>${num(x.priceCents, 1)}¢</td><td>${num(x.fairCents, 1)}¢, ${num(x.lowCents, 1)} to ${num(x.highCents, 1)}</td><td>${num(x.contracts)}</td><td>${x.paid ? "yes" : "no"}</td><td class="${x.cents > 0 ? "up" : "down"}">${signed(x.cents)}</td><td>${x.hedgedCents === null ? "" : signed(x.hedgedCents)}</td></tr>`).join("")}
</tbody></table></div>`
    : ""
}`;
}

const blank = (v: number | null, f: (v: number) => string): string => (v === null ? '<span class="dim">none</span>' : f(v));

function bookTable(book: BookLine[]): string {
  if (!book.length) return "";
  return `<h3>Kalshi's own book near the money</h3>
<p class="lead">Measured on Kalshi's stream alone, so it waits on nothing: over the final hour, while a contract had both a bid and an offer and their middle was between ${NEAR_MONEY_CENTS} and ${100 - NEAR_MONEY_CENTS} cents. Spread and size are weighted by how long each stood. A quote's life is how long one pair of best prices stood before either changed: it is the time a faster engine has.</p>
<div class="tbl"><table><thead><tr><th></th><th>Contracts</th><th>Hours of book</th><th>Near the money</th><th>Spread, middle</th><th>Spread, mean</th><th>Contracts at the bid, middle</th><th>At the offer, middle</th><th>Price changes a minute</th><th>A quote's life, middle</th></tr></thead><tbody>
${book.map((b) => `<tr><td>${esc(b.name)}</td><td>${num(b.contracts)}</td><td>${num(b.hours, 1)}</td><td>${Math.round(b.nearShare * 100)}%</td><td>${blank(b.spreadMedianCents, (v) => `${num(v, 1)}¢`)}</td><td>${blank(b.spreadMeanCents, (v) => `${num(v, 2)}¢`)}</td><td>${blank(b.bidSizeMedian, (v) => num(v))}</td><td>${blank(b.offerSizeMedian, (v) => num(v))}</td><td>${blank(b.priceChangesAMinute, (v) => num(v, 2))}</td><td>${blank(b.quoteLifeMedianSec, (v) => `${seconds(v)} s`)}</td></tr>`).join("")}
</tbody></table></div>`;
}

const stoodCells = (st: StoodLine | null, windows: number, contracts: number | null): string =>
  st
    ? `<td>${num(st.ended)} of ${num(windows)}</td><td>${num(st.medianSec, 2)} s</td><td>${num(st.p90Sec, 2)} s</td><td>${Math.round(st.under1Sec * 100)}%</td><td>${Math.round(st.from1To10Sec * 100)}%</td><td>${Math.round(st.from10To60Sec * 100)}%</td><td>${Math.round(st.over60Sec * 100)}%</td><td>${contracts === null ? "" : num(contracts)}</td>`
    : `<td>0 of ${num(windows)}</td><td colspan="7" class="dim">none seen to end</td>`;

const delay = (ms: number): string => (ms >= 1000 ? `${num(ms / 1000)} s` : `${num(ms)} ms`);
const stillCells = (still: StillLine[]): string => still.map((x) => `<td>${x.share === null ? '<span class="dim">none</span>' : `${Math.round(x.share * 100)}%`}</td>`).join("");
/** Could a price outside the band still be taken a given time after it was first there: what an engine's round trip has to beat. */
const stillTable = (rows: Array<[string, StillLine[], number]>): string =>
  `<div class="tbl"><table><thead><tr><th>Still there, and still outside the band, after</th><th>Windows</th>${STILL_AFTER_MS.map((ms) => `<th>${delay(ms)}</th>`).join("")}</tr></thead><tbody>${rows.map(([label, still, n], i) => `<tr${i === 0 ? ' class="all"' : ""}><td>${esc(label)}</td><td>${num(n)}</td>${stillCells(still)}</tr>`).join("")}</tbody></table></div>`;

const OPENER_WORD = { price: "The index price moved and Kalshi's quote stayed", book: "Kalshi's quote itself was put outside the band" } as const;

const priceFromWords = (s: StreamReplay): string => {
  const parts = [s.priceFrom.ticks ? `off a tick ${num(s.priceFrom.ticks)} times` : "", s.priceFrom.recorded ? `off the index recorded with the stream ${num(s.priceFrom.recorded)} times` : "", s.priceFrom.minuteBar ? `off the minute bar ${num(s.priceFrom.minuteBar)} times` : ""].filter(Boolean);
  if (!parts.length) return "";
  return `The fair price was worked ${parts.join(", ")}${s.priceFrom.medianAgeSec === null ? "" : `; at the middle window that price was ${num(s.priceFrom.medianAgeSec, 1)} seconds old`}.`;
};

export function streamSection(s: StreamReplay | null, off: string | null): string {
  if (!s) return `<h2>Kalshi's order book by stream</h2><p class="lead">${esc(off ?? "No stream was recorded on these days.")} With one, this section says how wide and how deep Kalshi's book is near the money, how long each price outside the band stood, what put it there, and what taking it made.</p>`;
  return `<h2>Kalshi's order book by stream <small>${num(s.bookChanges)} changes of a best bid or offer, ${num(s.contractsWatched)} contracts, ${num(s.ladders.seen)} ladders</small></h2>
${bookTable(s.book)}
<h3>Prices outside the band</h3>
<p class="lead"><b>${esc(takeWords(s.taken.all))}</b> ${esc(hedgedWords(s.taken.all))} A window opens when a contract's best offer is under the band after the fee, or its best bid over it, and lasts until Kalshi's price on that side changes. A resting price is taken once, at the price it opened at. How long it stood is every spell outside the band added up. ${priceFromWords(s)} ${s.priceFrom.ticks ? "" : "<b>Until the price is a tick these windows are a count of the method, not a result:</b> a stand-in price seconds old calls a quote that has already moved a window. "}${s.holes ? `The record has ${num(s.holes)} hole${s.holes === 1 ? "" : "s"} where the connection was lost: a window open at one is counted as standing at least that long.` : "The record has no holes."}</p>
${
  s.windows
    ? `<div class="tbl"><table><thead><tr><th>How long a price outside the band stood</th><th>Windows seen to end</th><th>Middle</th><th>Nine in ten under</th><th>Under 1 s</th><th>1 to 10 s</th><th>10 to 60 s</th><th>Over a minute</th><th>Contracts at the price, middle</th></tr></thead><tbody>
<tr class="all"><td>All</td>${stoodCells(s.stood, s.windows, s.medianContracts)}</tr>
${s.byOpener.filter((o) => o.taken).map((o) => `<tr><td>${esc(OPENER_WORD[o.openedBy])}</td>${stoodCells(o.stood, o.taken?.taken ?? 0, o.medianContracts)}</tr>`).join("")}
</tbody></table></div>
<p class="lead">The same as a question of speed: an order that reaches Kalshi this long after the price was first outside the band, does it find the price still there and still outside? Kalshi stamps its book in milliseconds, so 1 ms is the finest that can be read. A window cut by a hole before that moment is not counted for it.</p>
${stillTable([["All", s.still, s.windows], ...s.byOpener.filter((o) => o.taken).map((o): [string, StillLine[], number] => [OPENER_WORD[o.openedBy], o.still, o.taken?.taken ?? 0])])}`
    : `<p class="lead">No window outside the band was seen on the record.</p>`
}
${takeTable("Windows outside the band", "Windows", [takeRow("All", s.taken.all, true), ...s.byOpener.map((o) => takeRow(OPENER_WORD[o.openedBy], o.taken)), takeRow("Bought: an offer under the band", s.taken.buy), takeRow("Sold: a bid over the band", s.taken.sell), ...s.taken.byKind.map((c) => takeRow(c.name, c)), ...s.taken.byTimeLeft.map((c) => takeRow(`${c.timeLeft} left`, c))])}
${leftOutList(s.ladders.leftOut)}
${
  s.list.length
    ? `<div class="tbl"><table><thead><tr><th>Contract</th><th>New York</th><th>Outside the band</th><th>Price stood</th><th>Opened by</th><th>Side</th><th>Price</th><th>Fair, band</th><th>Contracts, fewest</th><th>Traded there</th><th>Paid</th><th>Cents after fee</th><th>With the offset</th></tr></thead><tbody>
${s.list.slice(0, 40).map((x) => `<tr><td>${esc(x.ticker)}</td><td>${esc(when(x.from))}</td><td>${x.cutShort ? "at least " : ""}${num(x.seconds, 2)} s</td><td>${x.cutShort ? "at least " : ""}${num(x.quoteSeconds, 2)} s</td><td>${x.openedBy === "price" ? "the index" : "the quote"}</td><td>${x.side === "buy" ? "bought" : "sold"}</td><td>${num(x.priceCents, 1)}¢</td><td>${num(x.fairCents, 1)}¢, ${num(x.lowCents, 1)} to ${num(x.highCents, 1)}</td><td>${num(x.contracts)}, ${num(x.fewest)}</td><td>${num(x.traded)}</td><td>${x.paid ? "yes" : "no"}</td><td class="${x.cents > 0 ? "up" : "down"}">${signed(x.cents)}</td><td>${x.hedgedCents === null ? "" : signed(x.hedgedCents)}</td></tr>`).join("")}
</tbody></table></div>`
    : ""
}`;
}

const restRow = (x: RestLine): string => {
  const c = x.all;
  const moved = x.delayMs === 0 ? "at once" : `${delay(x.delayMs)} late`;
  const share = (v: number | null): string => (v === null ? "" : `${Math.round(v * 100)}%`);
  return `<tr><td>Orders moved ${moved}${c ? few(c.ladders) : ""}</td><td>${num(x.placed)}</td><td>${num(x.filled)}</td><td>${num(x.contracts)}</td><td>${share(x.improvedShare)}</td><td>${share(x.throughShare)}</td><td>${x.waitMedianSec === null ? "" : `${seconds(x.waitMedianSec)} s`}</td>${centsCell(c, c?.ladders ?? 0)}${centsCell(c?.hedged ?? null, c?.ladders ?? 0)}<td>${c ? `${dollars(c.dollarsAtClip)}${c.dollarsSe === null ? "" : ` <span class="dim">± ${num(c.dollarsSe)}</span>`}` : ""}</td></tr>`;
};

/** Orders left resting at the edges of the band, on the same record and the same index price as the takings. */
export function restingSection(r: IndexReplay): string {
  const s = r.stream;
  if (!s) return "";
  const fast = s.resting.find((x) => x.delayMs === 0);
  return `<h2>Orders left resting <small>the same record, the same fair price, no taker fee</small></h2>
<p class="lead">Taking pays Kalshi's fee and needs a price that is wrong. The other way to trade the same fair price is to leave a bid just under the band and an offer just over it on every contract, and be taken. Each row is the same orders for an engine that moves them at a different speed when the band moves. <b>Paper, and kinder than a market would be in one way: nobody else reacts to our orders.</b> ${s.priceFrom.ticks ? "" : "Until the price is a tick, the orders here are placed off a price seconds old and are filled on it."}</p>
<div class="tbl"><table><thead><tr><th>Speed</th><th>Orders placed</th><th>Filled</th><th>Contracts filled</th><th>A better price than Kalshi's best</th><th>Filled by a price that came through</th><th>Placed to first fill, middle</th><th>Cents a contract</th><th>With the futures offset</th><th>Dollars at the contracts filled</th></tr></thead><tbody>
${s.resting.map(restRow).join("")}
</tbody></table></div>
${fast?.all ? takeTable("Orders moved at once", "Orders filled", [takeRow("All", fast.all, true), takeRow("Bids: bought under the band", fast.buy), takeRow("Offers: sold over the band", fast.sell), ...fast.byKind.map((c) => takeRow(c.name, c))]) : ""}
<ul>${r.resting.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`;
}

const money = (v: number): string => `${v < 0 ? "-" : ""}$${num(Math.abs(v), 2)}`;
const bookName = (x: { delayMs: number; improve: boolean }): string => `Orders moved ${x.delayMs === 0 ? "at once" : `${delay(x.delayMs)} late`}${x.improve ? "" : ", only ever joining Kalshi's best price"}`;

/** What a book made, in one plain sentence, held to the days the stop rule asks for. */
export function bookWords(b: QuoteBookLine | null): string {
  if (!b) return "Nothing was filled.";
  const said = `Over ${num(b.days)} day${b.days === 1 ? "" : "s"} the book ${b.aDay.mean < 0 ? "lost" : "made"} ${money(Math.abs(b.aDay.mean))} a day after the futures and their cost${b.aDay.se === null ? "" : `, give or take ${money(b.aDay.se)}`}.`;
  if (b.days < QUOTE_FEW_DAYS || b.aDay.se === null) return `${said} Under ${QUOTE_FEW_DAYS} days that is a count, not a result.`;
  if (Math.abs(b.aDay.mean) <= 2 * b.aDay.se) return `${said} That cannot be told from nothing.`;
  return `${said} That is clear of nothing on these days, ${b.aDay.mean > 0 ? "in favour of quoting" : "against quoting"}.`;
}

const quoteRow = (x: QuoteLine): string => {
  const b = x.book;
  if (!b) return `<tr><td>${esc(bookName(x))}</td><td>${num(x.placed)}</td><td colspan="10" class="dim">nothing filled</td></tr>`;
  const clear = b.days >= QUOTE_FEW_DAYS && b.aDay.se !== null && Math.abs(b.aDay.mean) > 2 * b.aDay.se;
  return `<tr><td>${esc(bookName(x))}${b.days < QUOTE_FEW_DAYS ? ' <small title="too few days to read anything into">count only</small>' : ""}</td><td>${num(x.placed)}</td><td>${num(x.filled)}</td><td>${num(x.contracts)}</td><td>${money(b.kalshiDollars)}</td><td>${money(b.futuresDollars)}</td><td>${money(b.costDollars)}</td><td class="${clear ? (b.aDay.mean > 0 ? "up" : "down") : ""}">${money(b.netDollars)}</td><td>${money(b.aDay.mean)}${b.aDay.se === null ? "" : ` <span class="dim">± ${num(b.aDay.se, 2)}</span>`}</td><td>${b.aLadder ? `${money(b.aLadder.mean)}${b.aLadder.se === null ? "" : ` <span class="dim">± ${num(b.aLadder.se, 2)}</span>`}` : '<span class="dim">not worked</span>'}</td><td>${num(b.futuresTraded)}, ${num(b.mostFutures)}</td><td>${num(b.mostHeld)}, ${money(b.worstLadderDollars)}</td></tr>`;
};

/** The same resting orders run as one book: limits, a lean, and one futures hedge with its cost. */
export function quotingSection(r: IndexReplay): string {
  const s = r.stream;
  if (!s || !s.quoting.length) return "";
  const shown = s.quoting.find((x) => x.delayMs === 100 && x.improve) ?? s.quoting[0];
  const joining = s.quoting.find((x) => !x.improve);
  return `<h2>Quoting both sides as one book <small>the same orders with limits, a lean, and one futures hedge</small></h2>
<p class="lead">The rows above judge each order alone. A firm that quotes holds a book: its fills add up to a position, the position limits and leans what it quotes next, and one futures position is held against all of it and paid for. Each row here is that book for one engine. <b>${esc(bookName(shown))}: ${esc(bookWords(shown.book))}</b>${joining ? ` ${esc(bookName(joining))}: ${esc(bookWords(joining.book))}` : ""} <b>Paper: no order was placed, and these are not earnings.</b> ${s.priceFrom.ticks ? "" : "Until the price is a tick, these orders are placed off a price seconds old and are filled on it."}</p>
<div class="tbl"><table><thead><tr><th>Book</th><th>Orders placed</th><th>Filled</th><th>Contracts filled</th><th>Kalshi's contracts</th><th>The futures</th><th>Cost of the futures</th><th>Net</th><th>Net a day</th><th>A ladder with its own hedge</th><th>Futures traded, most held</th><th>Most contracts held, most a ladder could lose</th></tr></thead><tbody>
${s.quoting.map(quoteRow).join("")}
</tbody></table></div>
${shown.all ? takeTable(`${bookName(shown)}: each order alone`, "Orders filled", [takeRow("All", shown.all, true), takeRow("Bids", shown.buy), takeRow("Offers", shown.sell), ...shown.byKind.map((c) => takeRow(c.name, c))]) : ""}
${
  shown.book && shown.book.byDay.length > 1
    ? `<div class="tbl"><table><thead><tr><th>${esc(bookName(shown))}, by day</th><th>Orders filled</th><th>Contracts</th><th>Kalshi's contracts</th><th>The futures</th><th>Cost of the futures</th><th>Net</th></tr></thead><tbody>
${shown.book.byDay.map((d) => `<tr><td>${esc(d.day)}</td><td>${num(d.filled)}</td><td>${num(d.contracts)}</td><td>${money(d.kalshiDollars)}</td><td>${money(d.futuresDollars)}</td><td>${money(d.costDollars)}</td><td class="${d.netDollars > 0 ? "up" : d.netDollars < 0 ? "down" : ""}">${money(d.netDollars)}</td></tr>`).join("")}
</tbody></table></div>`
    : ""
}
<ul>${r.quoting.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`;
}

/** The trade trigger: the same record with the price moving only when the future trades, beside the run on its quotes. */
export function triggerSection(r: IndexReplay): string {
  const head = "<h2>The trade trigger</h2>";
  const what = "A fill is the first news a firm gets that the future moved, and a trade on the public feed is the same news a moment later. Here the record is replayed twice: once with the fair price moving on every change of the future's best bid and offer, once moving only when the future trades.";
  const q = r.stream;
  const t = r.streamOnTrades;
  if (!q || !t) return `${head}<p class="lead">${what} <b>Waiting on a tick file that holds both the future's quotes and its trades, for a day the stream recorded.</b> The firm's own fills, sent with the time its system received each, would be set beside the two as a third row.</p>`;
  const moved = (s: StreamReplay): StreamReplay["byOpener"][number] | undefined => s.byOpener.find((o) => o.openedBy === "price");
  const row = (label: string, windows: number, stood: StoodLine | null, still: StillLine[], take: TakeLine | null): string =>
    `<tr><td>${esc(label)}</td><td>${num(windows)}</td><td>${stood ? `${num(stood.medianSec, 2)} s` : ""}</td>${stillCells(still)}${centsCell(take, take?.ladders ?? 0)}${centsCell(take?.hedged ?? null, take?.ladders ?? 0)}</tr>`;
  const all = (label: string, s: StreamReplay): string => row(label, s.windows, s.stood, s.still, s.taken.all);
  const byIndex = (label: string, s: StreamReplay): string => {
    const o = moved(s);
    return row(label, o?.taken?.taken ?? 0, o?.stood ?? null, o?.still ?? [], o?.taken ?? null);
  };
  return `${head}<p class="lead">${what} The rows that matter most are the windows the index opened: the future moved and Kalshi's quote was still where it had been. The firm's own fills, sent with the time its system received each, would be a third pair of rows.</p>
<div class="tbl"><table><thead><tr><th>Fair price moves on</th><th>Windows</th><th>Outside the band, middle</th>${STILL_AFTER_MS.map((ms) => `<th>Still there after ${delay(ms)}</th>`).join("")}<th>Cents a contract</th><th>With the futures offset</th></tr></thead><tbody>
${all("The future's quotes, all windows", q)}
${all("The future's trades, all windows", t)}
${byIndex("The future's quotes, windows the index opened", q)}
${byIndex("The future's trades, windows the index opened", t)}
</tbody></table></div>`;
}

export function renderReplayHtml(view: ReplayView): string {
  if (view.state === "reading") return shell("Final hour replay", `<h1>Final hour replay</h1><p class="lead">Kalshi's trades and the index's one-minute bars are being read. The first read of a day takes a few minutes; after that the day is kept. This page refreshes itself.</p><p class="lead">${esc(view.progress)}</p>`, 15);
  if (view.state === "failed") return shell("Final hour replay", `<h1>Final hour replay</h1><p class="lead">The replay could not be built: ${esc(view.error)}. This page tries again when it refreshes.</p>`, 60);
  const r = view.replay;
  return shell(
    "Final hour replay",
    `<h1>Final hour replay <small>${esc(r.days.length > 3 ? `${r.days[0]} to ${r.days[r.days.length - 1]}, ${r.days.length}` : r.days.join(", "))} New York days</small></h1>
<p class="lead">The final hour of the S&amp;P 500 and Nasdaq 100 contracts that settle in 15 minutes or on the hour, run again against prices known the day after. <b>${esc(r.paper)}</b>${view.refreshing ? " A newer replay is being read." : ""}</p>
${priceSection(r)}
${tapeSection(r.tape)}
${streamSection(r.stream, r.streamOff)}
${restingSection(r)}
${quotingSection(r)}
${triggerSection(r)}
<h2>What these figures are not</h2>
<ul>${r.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`,
  );
}
